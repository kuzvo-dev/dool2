import type { RunHandle, TurnEvent } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { createPiBrain } from './brain.js'

const noop: RunHandle = { toolResult() {}, steer() {}, abort() {} }

function sse(events: string[]): Response {
  return new Response(`${events.join('\n\n')}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}

const WITH_USAGE = [
  'data: {"type":"message_start","message":{"usage":{"input_tokens":120,"cache_read_input_tokens":4000,"cache_creation_input_tokens":300,"output_tokens":1}}}',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
  'data: {"type":"content_block_stop","index":0}',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}',
  'data: {"type":"message_stop"}',
]

function capture(): { fetch: typeof fetch; bodies: unknown[] } {
  const bodies: unknown[] = []
  const fetch = (async (_u: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)))
    return sse(WITH_USAGE)
  }) as unknown as typeof fetch
  return { fetch, bodies }
}

async function collect(it: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const out: TurnEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

describe('anthropic prompt caching (ADR 0050)', () => {
  it('marks the end of the stable system prefix and the last message as cache breakpoints', async () => {
    const { fetch, bodies } = capture()
    const brain = createPiBrain({ apiKey: 'k', model: 'm', fetch })
    await collect(
      brain.run(
        {
          system: 'persona\n\nskills',
          systemParts: [{ text: 'persona', cacheable: true }, { text: 'skills' }],
          messages: [
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'yo' },
            { role: 'user', content: 'go' },
          ],
        },
        noop,
      ),
    )
    const body = bodies[0] as { system: unknown[]; messages: { content: unknown }[] }
    expect(body.system).toEqual([
      { type: 'text', text: 'persona', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'skills' },
    ])
    expect(body.messages[0]?.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(body.messages.at(-1)?.content).toEqual([
      { type: 'text', text: 'go', cache_control: { type: 'ephemeral' } },
    ])
  })

  it('keeps a plain string system prompt when no part is cacheable', async () => {
    const { fetch, bodies } = capture()
    const brain = createPiBrain({ apiKey: 'k', model: 'm', fetch })
    await collect(brain.run({ system: 's', messages: [{ role: 'user', content: 'go' }] }, noop))
    const body = bodies[0] as { system: unknown; messages: { content: unknown }[] }
    expect(body.system).toBe('s')
    expect(body.messages[0]?.content).toEqual([{ type: 'text', text: 'go' }])
  })

  it('reports usage with cache reads/writes before turn_end', async () => {
    const { fetch } = capture()
    const brain = createPiBrain({ apiKey: 'k', model: 'm', fetch })
    const ev = await collect(brain.run({ system: 's', messages: [{ role: 'user', content: 'go' }] }, noop))
    expect(ev.at(-2)).toEqual({
      kind: 'usage',
      usage: { input: 120, output: 42, cacheRead: 4000, cacheWrite: 300 },
    })
    expect(ev.at(-1)).toEqual({ kind: 'turn_end', stop: 'done' })
  })

  it('uses the per-request model when the engine picks one', async () => {
    const { fetch, bodies } = capture()
    const brain = createPiBrain({ apiKey: 'k', model: 'big', fetch })
    await collect(
      brain.run({ system: 's', model: 'small', messages: [{ role: 'user', content: 'go' }] }, noop),
    )
    expect((bodies[0] as { model: string }).model).toBe('small')
  })
})
