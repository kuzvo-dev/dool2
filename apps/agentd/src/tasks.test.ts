// Background task sessions (ADR 0062): a long `task` runs as its own session, the conversation is not blocked, its
// report rides into the next turn tagged as from another agent, its approvals become cards, and it can be cancelled.

import type { Brain } from '@dool2/brains'
import type { TurnEvent, TurnInput } from '@dool2/core'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent } from './agentd.js'

const end = (stop: 'tool' | 'done'): TurnEvent => ({ kind: 'turn_end', stop })
const bgRound: TurnEvent[] = [
  {
    kind: 'tool_call',
    call: { id: 't1', name: 'task', args: { kind: 'work', goal: 'track the price', background: true } },
  },
  end('tool'),
]

function recording(rounds: TurnEvent[][], seen: TurnInput[]): Brain {
  const inner = scriptedBrain(rounds)
  return {
    ...inner,
    async *run(input, handle) {
      seen.push(input)
      yield* inner.run(input, handle)
    },
  }
}

describe('background task sessions', () => {
  it('runs apart from the turn and reports into the next one', async () => {
    const seen: TurnInput[] = []
    const events: AgentdEvent[] = []
    const agentd = new Agentd({
      brain: recording([bgRound, [end('done')], [end('done')]], seen),
      bridges: makeFakeBridges(),
      subBrain: () => scriptedBrain([[{ kind: 'text', text: 'Price is 9,000 KRW now.' }, end('done')]]),
      onBackground: (e) => events.push(e),
    })
    const first = await agentd.send('watch the price of X')
    expect(first.stop).toBe('done')
    const [task] = agentd.tasks()
    expect(task?.goal).toBe('track the price')
    await agentd.taskDone(task?.id ?? '')
    expect(agentd.tasks()[0]?.status).toBe('done')
    expect(events.find((e) => e.type === 'task')).toMatchObject({ type: 'task', phase: 'end', stop: 'done' })

    await agentd.send('any news?')
    const next = (seen.at(-1)?.messages ?? []).map((m) => m.content).join('\n\n')
    expect(next).toContain('<dool2-agent-report>')
    expect(next).toContain('Price is 9,000 KRW now.')
    expect(next).toContain('not the person')
  })

  it('turns its approvals into cards and can be cancelled', async () => {
    const events: AgentdEvent[] = []
    const bridges = makeFakeBridges()
    bridges.page.snapshot = async (): Promise<PageSnapshot> => ({
      url: 'https://shop.example.com/checkout',
      title: 'Checkout',
      nodes: [{ ref: 'e2', role: 'button', name: 'Pay 50,000 won' }],
    })
    const agentd = new Agentd({
      brain: scriptedBrain([bgRound, [end('done')]]),
      bridges,
      subBrain: () =>
        scriptedBrain([
          [
            {
              kind: 'tool_call',
              call: {
                id: 'c',
                name: 'code',
                args: { code: 'await page.snapshot(); await page.click("e2")' },
              },
            },
            end('tool'),
          ],
          [{ kind: 'text', text: 'Paused at payment.' }, end('done')],
        ]),
      onBackground: (e) => events.push(e),
    })
    await agentd.send('buy it when cheap')
    const id = agentd.tasks()[0]?.id ?? ''
    await agentd.taskDone(id)
    expect(events.some((e) => e.type === 'approvalNeeded')).toBe(true)
    expect(agentd.pending()).toHaveLength(1)
    expect(agentd.cancelTask(id)).toBe(false)
  })

  it('cancel stops a running background task', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const slow: Brain = {
      ...scriptedBrain([]),
      async *run() {
        await gate
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const agentd = new Agentd({
      brain: scriptedBrain([bgRound, [end('done')]]),
      bridges: makeFakeBridges(),
      subBrain: () => slow,
    })
    await agentd.send('long job')
    const id = agentd.tasks()[0]?.id ?? ''
    expect(agentd.cancelTask(id)).toBe(true)
    release()
    await agentd.taskDone(id)
    expect(agentd.tasks()[0]?.status).toBe('aborted')
  })

  it('the big stop cancels running background tasks (ADR 0064)', async () => {
    const gate = new Promise<void>(() => {})
    const slow: Brain = {
      ...scriptedBrain([]),
      async *run() {
        await gate
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const agentd = new Agentd({
      brain: scriptedBrain([bgRound, [end('done')]]),
      bridges: makeFakeBridges(),
      subBrain: () => slow,
    })
    await agentd.send('long job')
    const id = agentd.tasks()[0]?.id ?? ''
    expect(agentd.stopAll().tasks).toBe(1)
    await agentd.taskDone(id)
    expect(agentd.tasks()[0]?.status).toBe('aborted')
  })
})
