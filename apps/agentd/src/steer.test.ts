import type { Brain } from '@dool2/brains'
import type { TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent } from './agentd.js'

/** A brain whose first round waits on `gate` after calling a tool, so a test can steer while it runs. */
function slowToolBrain(gate: Promise<void>, seen: TurnInput[]): Brain {
  let round = 0
  return {
    id: 'pi',
    label: 'slow',
    async ready() {
      return true
    },
    async *run(input): AsyncIterable<TurnEvent> {
      seen.push(structuredClone(input))
      if (round++ === 0) {
        yield { kind: 'text', text: 'Looking for Friday.' }
        await gate
        yield { kind: 'tool_call', call: { id: 'm1', name: 'memory', args: { q: 'trip' } } }
        yield { kind: 'turn_end', stop: 'tool' }
        return
      }
      yield { kind: 'text', text: 'Switched to Saturday.' }
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

describe('Agentd run handle (ADR 0049)', () => {
  it('a message sent while a turn runs is injected into that turn, and events stream live', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const seen: TurnInput[] = []
    const agentd = new Agentd({ brain: slowToolBrain(gate, seen), bridges: makeFakeBridges() })
    const events: AgentdEvent[] = []
    expect(agentd.steer('too early')).toBe(false)

    const sending = agentd.send('book Friday', { onEvent: (e) => events.push(e) })
    await new Promise((r) => setTimeout(r, 0))
    expect(agentd.running).toBe(true)
    // live: the first text arrived before the turn ended
    expect(events.some((e) => e.type === 'text')).toBe(true)
    expect(agentd.steer('make it Saturday')).toBe(true)
    release()
    const result = await sending

    expect(seen[1]?.messages.some((m) => m.role === 'user' && m.content === 'make it Saturday')).toBe(true)
    expect(events.some((e) => e.type === 'steer' && e.text === 'make it Saturday')).toBe(true)
    expect(result.stop).toBe('done')
    expect(agentd.running).toBe(false)
    expect(agentd.steer('after')).toBe(false)
  })

  it('abort stops the running turn', async () => {
    const gate = new Promise<void>(() => {})
    const agentd = new Agentd({ brain: slowToolBrain(gate, []), bridges: makeFakeBridges() })
    const sending = agentd.send('go')
    await new Promise((r) => setTimeout(r, 0))
    expect(agentd.abort()).toBe(true)
    const result = await sending
    expect(result.stop).toBe('aborted')
    expect(agentd.abort()).toBe(false)
  })
})
