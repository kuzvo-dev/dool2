// A brain that takes steering itself (the resident Claude program, ADR 0054): a message sent mid-turn goes straight
// to it instead of waiting for the next tool result, and a message it refuses stays on the loop's own path.
import type { Brain } from '@dool2/brains'
import type { TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn, type TranscriptItem } from './engine.js'
import { RunController } from './run-controller.js'

function steerableBrain(opts: {
  accept: boolean
  gate: Promise<void>
  seen: TurnInput[]
  taken: string[]
}): Brain {
  return {
    id: 'claude',
    label: 'steerable',
    async ready() {
      return true
    },
    async *run(input, handle): AsyncIterable<TurnEvent> {
      opts.seen.push(structuredClone(input))
      handle.takeSteering?.((text) => {
        if (!opts.accept) return false
        opts.taken.push(text)
        return true
      })
      try {
        yield { kind: 'metric', metric: { name: 'first_token', ms: 5, mode: 'resident', warm: true } }
        yield { kind: 'text', text: 'Looking for Friday. ' }
        if (opts.seen.length === 1) await opts.gate
        yield { kind: 'text', text: opts.taken.length > 0 ? 'Saturday then.' : 'Done.' }
        yield { kind: 'turn_end', stop: 'done' }
      } finally {
        handle.takeSteering?.(undefined)
      }
    },
  }
}

describe('steering into a brain that takes it itself', () => {
  it('hands a mid-turn message to the running brain and records it in the transcript', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const seen: TurnInput[] = []
    const taken: string[] = []
    const controller = new RunController()
    const events: TranscriptItem[] = []
    const done = runTurn(
      { brain: steerableBrain({ accept: true, gate, seen, taken }), bridges: makeFakeBridges() },
      {
        message: 'Book Friday',
        controller,
        onEvent: (e) => {
          events.push(e)
          if (e.kind === 'text' && e.text.startsWith('Looking')) {
            controller.steer('Actually, Saturday')
            open()
          }
        },
      },
    )
    const result = await done
    expect(taken).toEqual(['Actually, Saturday'])
    // One brain round: the message did not need its own round or a tool result to ride on.
    expect(seen).toHaveLength(1)
    expect(result.transcript).toContainEqual({ kind: 'steer', text: 'Actually, Saturday' })
    expect(events).toContainEqual({
      kind: 'metric',
      metric: { name: 'first_token', ms: 5, mode: 'resident', warm: true },
    })
    expect(result.stop).toBe('done')
  })

  it('keeps a message the brain refused for the next round', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const seen: TurnInput[] = []
    const controller = new RunController()
    const result = await runTurn(
      { brain: steerableBrain({ accept: false, gate, seen, taken: [] }), bridges: makeFakeBridges() },
      {
        message: 'Book Friday',
        controller,
        onEvent: (e) => {
          if (e.kind === 'text' && e.text.startsWith('Looking') && seen.length === 1) {
            controller.steer('Actually, Saturday')
            open()
          }
        },
      },
    )
    expect(seen).toHaveLength(2)
    expect(seen[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'Actually, Saturday' })
    expect(result.stop).toBe('done')
  })
})
