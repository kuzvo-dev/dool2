// ADR 0059: matched site skills ride with the message, so the system prompt (and with it the cached prefix) stays the
// same for the whole conversation segment. Measured with the daemon's own `usage` events (cacheHitRate), against a
// brain that caches like a provider does: the longest unchanged start of the request is read from the cache.
import type { Brain } from '@dool2/brains'
import type { TurnInput } from '@dool2/core'
import type { EngineSkill } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent } from './agentd.js'

const tips = (site: string): string =>
  Array.from(
    { length: 40 },
    (_, i) => `- ${site} tip ${i}: read the order list before clicking anything.`,
  ).join('\n')

const skills: EngineSkill[] = [
  { meta: { id: 'shop-a', name: 'Shop A', autoInject: { url: ['shop-a.example/*'] } }, body: tips('Shop A') },
  { meta: { id: 'shop-b', name: 'Shop B', autoInject: { url: ['shop-b.example/*'] } }, body: tips('Shop B') },
]

/** One token per 4 characters, like the engine's own estimate. */
const tokens = (text: string): number => Math.ceil(text.length / 4)

/** A brain that caches like a provider: the start of the request that matches the previous request is a cache read. */
function cachingBrain(): { brain: Brain; systems: string[] } {
  let previous = ''
  const systems: string[] = []
  const brain: Brain = {
    id: 'pi',
    label: 'Caching fake',
    async ready() {
      return true
    },
    async *run(input: TurnInput) {
      systems.push(input.system)
      const request = [input.system, ...input.messages.map((m) => `${m.role}: ${m.content}`)].join('\n\n')
      let same = 0
      while (same < request.length && same < previous.length && request[same] === previous[same]) same++
      previous = request
      yield { kind: 'text' as const, text: 'Done.' }
      yield {
        kind: 'usage' as const,
        usage: { input: tokens(request.slice(same)), output: 2, cacheRead: tokens(request.slice(0, same)) },
      }
      yield { kind: 'turn_end' as const, stop: 'done' as const }
    },
  }
  return { brain, systems }
}

/**
 * The old layout, for the before/after: the skills in the system prompt. Wraps the brain so its request looks like the
 * pre-0059 one (every note of the request folded into the system prompt).
 */
function skillsInSystem(inner: Brain): Brain {
  return {
    ...inner,
    run(input: TurnInput, handle) {
      const notes = input.messages.filter((m) => m.role === 'user' && m.content.startsWith('[Site notes'))
      const last = notes.at(-1)
      return inner.run(
        {
          ...input,
          system: last ? `${input.system}\n\n${last.content}` : input.system,
          messages: input.messages.filter((m) => !notes.includes(m)),
        },
        handle,
      )
    },
  }
}

const answer = (q: string): string =>
  `Here is what I found for "${q}":\n${Array.from({ length: 60 }, (_, i) => `${i + 1}. item ${i}: 12,300 won, arrives Tuesday`).join('\n')}`

/** A conversation that moves between sites: the hit rate of each message after the first. */
async function conversation(oldLayout = false): Promise<{ rates: number[]; systems: string[] }> {
  const { brain, systems } = cachingBrain()
  const agentd = new Agentd({
    brain: oldLayout ? skillsInSystem(brain) : brain,
    bridges: makeFakeBridges(),
    skills,
  })
  const steps: { message: string; url?: string }[] = [
    { message: 'show my orders', url: 'https://shop-a.example/orders' },
    { message: 'and the delivery of the last one', url: 'https://shop-a.example/orders/1' },
    { message: 'now compare with the other shop', url: 'https://shop-b.example/list' },
    { message: 'which one is cheaper?' },
    { message: 'go back to the first shop', url: 'https://shop-a.example/' },
  ]
  const history: { role: 'user' | 'assistant'; content: string }[] = []
  const rates: number[] = []
  for (const step of steps) {
    const usage: number[] = []
    await agentd.send(step.message, {
      ...(step.url ? { url: step.url } : {}),
      history: [...history],
      onEvent: (e: AgentdEvent) => {
        if (e.type === 'usage') usage.push(e.cacheHitRate)
      },
    })
    rates.push(usage[0] ?? 0)
    // A real answer reads pages and lists results, so the conversation grows faster than any one skill note.
    history.push(
      { role: 'user', content: step.message },
      { role: 'assistant', content: answer(step.message) },
    )
  }
  return { rates: rates.slice(1), systems }
}

describe('a stable prefix across a conversation segment (ADR 0059)', () => {
  it('sends the same system prompt for every message, whichever site skill matched', async () => {
    const { systems } = await conversation()
    expect(new Set(systems).size).toBe(1)
    expect(systems[0]).not.toContain('Shop A tip')
  })

  it('keeps the cache hit rate high when the person moves between sites', async () => {
    const after = await conversation()
    const before = await conversation(true)
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
    // Messages 2..5: same site, to the other site, no site, back to the first site. With the skills in the system
    // prompt a site change breaks the prefix from the system prompt on, and the whole conversation is read again;
    // with the skills in the message, only the new note is.
    for (const i of [1, 3]) expect(after.rates[i] ?? 0).toBeGreaterThan((before.rates[i] ?? 0) + 0.3)
    // Where the skill set does not change, both layouts cost about the same.
    for (const i of [0, 2]) expect(after.rates[i] ?? 0).toBeGreaterThan((before.rates[i] ?? 0) - 0.05)
    expect(mean(after.rates)).toBeGreaterThan(mean(before.rates))
    console.log(
      `cacheHitRate per message after the first: skills in the message ${after.rates.map((r) => r.toFixed(2)).join(' ')}` +
        ` (mean ${mean(after.rates).toFixed(2)}); skills in the system prompt ${before.rates.map((r) => r.toFixed(2)).join(' ')}` +
        ` (mean ${mean(before.rates).toFixed(2)})`,
    )
  })
})
