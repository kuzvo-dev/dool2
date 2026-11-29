import type { Brain } from '@dool2/brains'
import type { TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { CacheTracker, hitRate } from './cache.js'
import { clearedNote, clearToolOutputs, contextHooks, estimateTokens, recentStart } from './context.js'
import { runTurn } from './engine.js'
import type { LoopContext, Message } from './hooks.js'
import { profileFor } from './models.js'

const ctx: LoopContext = {
  round: 1,
  messages: [],
  request: 'find the cheapest flight',
  signal: new AbortController().signal,
}
const big = (n: number) => 'x'.repeat(n)

describe('context management', () => {
  it('estimates Hangul denser than ASCII', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('가나다')).toBe(2)
  })

  it('keeps the recent window and clears long old tool outputs only', () => {
    const msgs: Message[] = [
      { role: 'user', content: 'q' },
      { role: 'tool', content: big(4000) },
      { role: 'tool', content: 'short fact' },
      { role: 'assistant', content: 'a' },
      { role: 'tool', content: big(4000) },
    ]
    const start = recentStart(msgs, 1_200)
    expect(start).toBe(2)
    const out = clearToolOutputs(msgs, start, 300)
    expect(out[1]?.content).toBe(clearedNote(4000))
    expect(out[2]?.content).toBe('short fact')
    expect(out[4]?.content).toBe(big(4000))
  })

  it('does nothing under the threshold', async () => {
    const h = contextHooks({ contextWindow: 100_000 })
    const msgs: Message[] = [{ role: 'user', content: 'hi' }]
    expect(await h.transformContext?.(msgs, ctx)).toEqual(msgs)
  })

  it('clears old tool outputs first, then summarizes the older part with the small model', async () => {
    const infos: string[] = []
    let summarized = ''
    const h = contextHooks({
      contextWindow: 10_000,
      keepRecentTokens: 2_000,
      summarize: async (text) => {
        summarized = text
        return '- asked for the cheapest flight\n- found 3 options'
      },
      onCompact: (i) => infos.push(i.mode),
    })
    const msgs: Message[] = [
      { role: 'user', content: 'find the cheapest flight' },
      ...Array.from(
        { length: 12 },
        (_, i): Message => ({ role: 'assistant', content: `step ${i} ${big(3000)}` }),
      ),
      { role: 'tool', content: 'latest result' },
    ]
    const out = (await h.transformContext?.(msgs, ctx)) ?? []
    expect(infos).toEqual(['summarized'])
    expect(summarized).toContain('Person: find the cheapest flight')
    expect(out[0]?.content).toContain('[Summary of the earlier part of this conversation]')
    expect(out[0]?.content).toContain('found 3 options')
    expect(out[0]?.content).toContain('find the cheapest flight')
    expect(out.at(-1)?.content).toBe('latest result')
    expect(out.length).toBeLessThan(msgs.length)
  })

  it('drops the older part with a note when the summarizer fails', async () => {
    const h = contextHooks({
      contextWindow: 5_000,
      keepRecentTokens: 500,
      summarize: async () => {
        throw new Error('quota')
      },
    })
    const msgs: Message[] = Array.from(
      { length: 10 },
      (): Message => ({ role: 'assistant', content: big(3000) }),
    )
    const out = (await h.transformContext?.(msgs, ctx)) ?? []
    expect(out[0]?.content).toContain('earlier messages were dropped')
  })

  it('drops images once they were sent', async () => {
    const h = contextHooks({ contextWindow: 1_000_000 })
    const shot: Message = {
      role: 'tool',
      content: 'screenshot',
      images: [{ mediaType: 'image/png', data: 'AAAA' }],
    }
    const first = (await h.transformContext?.([shot], ctx)) ?? []
    expect(first[0]?.images).toHaveLength(1)
    await h.prepareRequest?.({ system: '', messages: first }, ctx)
    const second = (await h.transformContext?.(first, ctx)) ?? []
    expect(second[0]?.images).toBeUndefined()
    expect(second[0]?.content).toContain('dropped after sending')
  })

  it('the engine installs compaction by default from the model profile', async () => {
    expect(profileFor('claude').contextWindow).toBe(200_000)
    expect(profileFor('unknown-brain').contextWindow).toBe(128_000)
    const seen: TurnInput[] = []
    const brain: Brain = {
      id: 'pi',
      label: 'x',
      async ready() {
        return true
      },
      async *run(input): AsyncIterable<TurnEvent> {
        seen.push(input)
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const history = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: big(30_000),
    }))
    const result = await runTurn(
      { brain, bridges: makeFakeBridges(), context: { contextWindow: 100_000 } },
      { message: 'and now?', history },
    )
    expect(result.transcript.some((t) => t.kind === 'compaction')).toBe(true)
    expect(seen[0]?.messages.at(-1)?.content).toBe('and now?')
    expect(seen[0]?.messages.length).toBeLessThan(41)
  })
})

describe('prompt cache accounting', () => {
  const input = (prefix: string): TurnInput => ({
    system: `${prefix}\n\nskills`,
    systemParts: [{ text: prefix, cacheable: true }, { text: 'skills' }],
    messages: [],
  })

  it('computes the hit rate over all prompt tokens', () => {
    expect(hitRate({ input: 100, output: 5, cacheRead: 900 })).toBeCloseTo(0.9)
    expect(hitRate({ input: 0, output: 0 })).toBe(0)
  })

  it('names the miss cause: first request, prefix changed, expired, below minimum, not reported', () => {
    let now = 0
    const t = new CacheTracker({ ttlMs: 1_000, now: () => now })
    expect(t.record(input('a'), { input: 5_000, output: 1, cacheWrite: 4_000 }).missCause).toBe(
      'first-request',
    )
    expect(t.record(input('a'), { input: 100, output: 1, cacheRead: 5_000 }).missCause).toBeUndefined()
    expect(t.record(input('b'), { input: 5_000, output: 1 }).missCause).toBe('prefix-changed')
    now = 5_000
    expect(t.record(input('b'), { input: 5_000, output: 1 }).missCause).toBe('expired')
    expect(t.record(input('b'), { input: 50, output: 1 }).missCause).toBe('below-minimum')
    expect(t.record(input('b'), undefined).missCause).toBe('not-reported')
  })

  it('the engine sends the cacheable prefix and records usage per round', async () => {
    const seen: TurnInput[] = []
    const brain: Brain = {
      id: 'pi',
      label: 'x',
      async ready() {
        return true
      },
      async *run(input): AsyncIterable<TurnEvent> {
        seen.push(input)
        yield { kind: 'text', text: 'hi' }
        yield { kind: 'usage', usage: { input: 50, output: 10, cacheRead: 2_000 } }
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const result = await runTurn(
      { brain, bridges: makeFakeBridges(), pinned: 'Call me Minji.' },
      { message: 'hi' },
    )
    expect(seen[0]?.systemParts?.[0]?.cacheable).toBe(true)
    expect(seen[0]?.systemParts?.[0]?.text).toContain('Call me Minji.')
    expect(result.usage).toHaveLength(1)
    expect(result.usage[0]?.cacheHitRate).toBeGreaterThan(0.9)
    expect(result.transcript.some((t) => t.kind === 'usage')).toBe(true)
  })
})
