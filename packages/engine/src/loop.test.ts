import type { Brain } from '@dool2/brains'
import type { RunHandle, ToolCall, ToolResult, TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runBatch, runTurn, steeringNote } from './engine.js'
import { composeHooks } from './hooks.js'
import { RunController } from './run-controller.js'
import { scriptedBrain } from './scripted-brain.js'

const call = (id: string, name: ToolCall['name'], args: unknown = {}): ToolCall => ({ id, name, args })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A brain that plays scripted rounds and records each TurnInput it was handed. */
function recordingBrain(
  rounds: ((handle: RunHandle) => AsyncIterable<TurnEvent>)[],
  seen: TurnInput[],
): Brain {
  let next = 0
  return {
    id: 'pi',
    label: 'Recording',
    async ready() {
      return true
    },
    run(input, handle) {
      seen.push(structuredClone(input))
      const r = rounds[next++]
      if (r) return r(handle)
      return (async function* () {
        yield { kind: 'turn_end', stop: 'done' } as TurnEvent
      })()
    },
  }
}

describe('runBatch', () => {
  it('runs independent calls in parallel and keeps code/approve on one ordered lane', async () => {
    const log: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    const exec = async (c: ToolCall): Promise<ToolResult> => {
      log.push(`start ${c.id}`)
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      await sleep(c.id === 'c1' ? 30 : 5)
      inFlight--
      log.push(`end ${c.id}`)
      return { id: c.id, content: c.id }
    }
    const isSeq = (c: ToolCall) => c.name === 'code' || c.name === 'approve'
    const results = await runBatch(
      [call('m1', 'memory'), call('c1', 'code'), call('m2', 'memory'), call('c2', 'code')],
      exec,
      isSeq,
    )
    // results in call order
    expect(results.map((r) => r.id)).toEqual(['m1', 'c1', 'm2', 'c2'])
    // c2 starts only after c1 ended (one lane), memory calls do not wait for code
    expect(log.indexOf('start c2')).toBeGreaterThan(log.indexOf('end c1'))
    expect(log.indexOf('end m2')).toBeLessThan(log.indexOf('end c1'))
    // parallel: more than one call was in flight at once
    expect(maxInFlight).toBeGreaterThan(1)
  })
})

describe('runTurn hooks', () => {
  it('passes per-round model/effort from prepareNextTurn and lets prepareRequest reshape the request', async () => {
    const seen: TurnInput[] = []
    const brain = recordingBrain([], seen)
    await runTurn(
      {
        brain,
        bridges: makeFakeBridges(),
        hooks: {
          prepareNextTurn: () => ({ model: 'small', effort: 'low' }),
          prepareRequest: (input) => ({ ...input, system: `${input.system}\n[pinned]` }),
        },
      },
      { message: 'hi' },
    )
    expect(seen[0]?.model).toBe('small')
    expect(seen[0]?.effort).toBe('low')
    expect(seen[0]?.system.endsWith('[pinned]')).toBe(true)
  })

  it('transformContext replaces the working messages the next round sees', async () => {
    const seen: TurnInput[] = []
    const brain = recordingBrain(
      [
        async function* () {
          yield { kind: 'tool_call', call: call('a', 'memory', { q: 'x' }) }
          yield { kind: 'turn_end', stop: 'tool' }
        },
      ],
      seen,
    )
    await runTurn(
      {
        brain,
        bridges: makeFakeBridges(),
        hooks: {
          transformContext: (msgs) =>
            msgs.map((m) => (m.role === 'tool' ? { ...m, content: '[cleared]' } : m)),
        },
      },
      { message: 'go' },
    )
    expect(seen[1]?.messages.at(-1)).toMatchObject({ role: 'tool', content: '[cleared]', toolCallId: 'a' })
    // the round's calls ride on one assistant entry, so an API brain pairs each result with its call
    expect(seen[1]?.messages.at(-2)?.toolCalls?.map((c) => c.id)).toEqual(['a'])
  })

  it('beforeToolCall can answer a call without running it; afterToolCall can rewrite the result', async () => {
    const bridges = makeFakeBridges()
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'tool_call', call: call('c1', 'code', { code: 'page.snapshot()' }) },
            { kind: 'tool_call', call: call('m1', 'memory', { q: 'x' }) },
            { kind: 'turn_end', stop: 'tool' },
          ],
        ]),
        bridges,
        hooks: {
          beforeToolCall: (c) =>
            c.name === 'code' ? { result: { id: c.id, content: 'answered early' } } : undefined,
          afterToolCall: (c, r) => (c.name === 'memory' ? { ...r, content: 'rewritten' } : undefined),
        },
      },
      { message: 'go' },
    )
    expect(bridges.calls).not.toContain('page.snapshot')
    const contents = result.transcript.flatMap((t) => (t.kind === 'tool_result' ? [t.result.content] : []))
    expect(contents).toEqual(['answered early', 'rewritten'])
  })

  it('finishTurn can send the turn back to work, and the loop ends when it is satisfied', async () => {
    const seen: TurnInput[] = []
    const brain = recordingBrain(
      [
        async function* () {
          yield { kind: 'text', text: 'Done, probably.' }
          yield { kind: 'turn_end', stop: 'done' }
        },
        async function* () {
          yield { kind: 'text', text: 'Now really done.' }
          yield { kind: 'turn_end', stop: 'done' }
        },
      ],
      seen,
    )
    const answers: string[] = []
    const result = await runTurn(
      {
        brain,
        bridges: makeFakeBridges(),
        hooks: {
          finishTurn: (ctx) => {
            answers.push(ctx.answer)
            return ctx.continues === 0 ? { continueWith: 'remaining: the price' } : undefined
          },
        },
      },
      { message: 'find it' },
    )
    expect(result.stop).toBe('done')
    expect(answers).toEqual(['Done, probably.', 'Now really done.'])
    expect(seen[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'remaining: the price' })
  })

  it('composeHooks chains tool hooks and takes the first finishTurn that continues', async () => {
    const h = composeHooks(
      { afterToolCall: (_c, r) => ({ ...r, content: `${r.content}+a` }), finishTurn: () => undefined },
      {
        afterToolCall: (_c, r) => ({ ...r, content: `${r.content}+b` }),
        finishTurn: () => ({ continueWith: 'x' }),
      },
    )
    const ctx = { round: 0, messages: [], request: '', signal: new AbortController().signal }
    const r = await h.afterToolCall?.(call('1', 'memory'), { id: '1', content: 'r' }, ctx)
    expect(r?.content).toBe('r+a+b')
    const d = await h.finishTurn?.({ ...ctx, answer: '', evidence: [], continues: 0 })
    expect(d?.continueWith).toBe('x')
  })
})

describe('runTurn steering, follow-ups, abort', () => {
  it('injects a message sent mid-turn before the next round (loop-run tools)', async () => {
    const controller = new RunController()
    const seen: TurnInput[] = []
    const brain = recordingBrain(
      [
        async function* () {
          // The person types while the first round works.
          controller.steer('actually make it Saturday')
          yield { kind: 'tool_call', call: call('m1', 'memory', { q: 'booking' }) }
          yield { kind: 'turn_end', stop: 'tool' }
        },
      ],
      seen,
    )
    const result = await runTurn(
      { brain, bridges: makeFakeBridges() },
      { message: 'book Friday', controller },
    )
    expect(seen).toHaveLength(2)
    expect(seen[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'actually make it Saturday' })
    expect(result.transcript.some((t) => t.kind === 'steer' && t.text === 'actually make it Saturday')).toBe(
      true,
    )
    expect(controller.finished).toBe(true)
    expect(controller.steer('too late')).toBe(false)
  })

  it('rides a mid-turn message on the next tool result for a brain that services its own tools', async () => {
    const controller = new RunController()
    let seenResult = ''
    const brain = recordingBrain(
      [
        async function* (handle) {
          controller.steer('use the other card')
          const c = call('m1', 'memory', { q: 'card' })
          const r = await handle.tools?.(c)
          seenResult = r?.content ?? ''
          yield { kind: 'tool_call', call: c, serviced: true }
          yield { kind: 'turn_end', stop: 'done' }
        },
      ],
      [],
    )
    await runTurn({ brain, bridges: makeFakeBridges() }, { message: 'pay', controller })
    expect(seenResult).toContain(steeringNote(['use the other card']))
  })

  it('a message sent while the brain answers gets its own round instead of being dropped', async () => {
    const controller = new RunController()
    const seen: TurnInput[] = []
    const brain = recordingBrain(
      [
        async function* () {
          yield { kind: 'text', text: 'Here you go.' }
          controller.steer('and the weather?')
          yield { kind: 'turn_end', stop: 'done' }
        },
      ],
      seen,
    )
    await runTurn({ brain, bridges: makeFakeBridges() }, { message: 'news', controller })
    expect(seen).toHaveLength(2)
    expect(seen[1]?.messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Here you go.' },
      { role: 'user', content: 'and the weather?' },
    ])
  })

  it('runs follow-ups after the work, in the same turn', async () => {
    const controller = new RunController()
    controller.followUp('then summarize')
    const seen: TurnInput[] = []
    await runTurn(
      { brain: recordingBrain([], seen), bridges: makeFakeBridges() },
      { message: 'first', controller },
    )
    expect(seen).toHaveLength(2)
    expect(seen[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'then summarize' })
  })

  it('abort ends the turn at once even while the brain is waiting', async () => {
    const controller = new RunController()
    const brain = recordingBrain(
      [
        async function* () {
          yield { kind: 'text', text: 'working' }
          await sleep(5_000)
          yield { kind: 'turn_end', stop: 'done' }
        },
      ],
      [],
    )
    const items: string[] = []
    const t0 = Date.now()
    const p = runTurn(
      { brain, bridges: makeFakeBridges() },
      { message: 'go', controller, onEvent: (i) => items.push(i.kind) },
    )
    await sleep(20)
    controller.abort()
    const result = await p
    expect(result.stop).toBe('aborted')
    expect(Date.now() - t0).toBeLessThan(1_000)
    // streamed live, before the turn ended
    expect(items).toContain('text')
  })

  it('streams every transcript item through onEvent in order', async () => {
    const items: string[] = []
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'text', text: 'a' },
            { kind: 'tool_call', call: call('m1', 'memory') },
            { kind: 'turn_end', stop: 'tool' },
          ],
        ]),
        bridges: makeFakeBridges(),
      },
      { message: 'go', onEvent: (i) => items.push(i.kind) },
    )
    // status items are live-only (one in-place line); everything else is the transcript, in order
    expect(items[0]).toBe('status')
    expect(items.filter((k) => k !== 'status')).toEqual(result.transcript.map((t) => t.kind))
  })
})
