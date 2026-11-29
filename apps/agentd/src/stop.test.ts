import type { Brain } from '@dool2/brains'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd, type StopSummary } from './agentd.js'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** A brain that never finishes its first round on its own, so the big stop has a turn to stop. */
function hangingBrain(): Brain {
  return {
    id: 'pi',
    label: 'hang',
    async ready() {
      return true
    },
    async *run() {
      yield { kind: 'text', text: 'working' }
      await new Promise(() => {})
    },
  }
}

/** Fake bridges with a pay button on tab 3, so a turn leaves an approval card waiting. */
function payBridges() {
  const fake = makeFakeBridges()
  fake.page.snapshot = async (): Promise<PageSnapshot> => ({
    url: 'https://shop.example.com/checkout',
    title: 'Checkout',
    nodes: [{ ref: 'e2', role: 'button', name: 'Pay 50,000 won' }],
  })
  return { ...fake, page: { ...fake.page, currentTab: () => 3 } }
}

describe('the big stop (ADR 0064)', () => {
  it('stops the turn, drops waiting approvals, gives handed-over tabs back and runs every stopper', async () => {
    const payTurn = scriptedBrain([
      [
        {
          kind: 'tool_call',
          call: { id: 'c1', name: 'code', args: { code: 'await page.snapshot(); await page.click("e2")' } },
        },
        { kind: 'turn_end', stop: 'tool' },
      ],
    ])
    const agentd = new Agentd({ brain: payTurn, bridges: payBridges() })
    await agentd.send('pay for the order')
    expect(agentd.pending()).toHaveLength(1)

    const handed = agentd.handoff.begin({ tabId: 3, reason: 'Solve it', why: 'captcha' })
    let sheets = 2
    agentd.addStopper(() => {
      const n = sheets
      sheets = 0
      return { requests: n }
    })
    agentd.addStopper(() => ({ tasks: 1 }))
    agentd.addStopper(() => {
      throw new Error('a broken part')
    })
    const heard: StopSummary[] = []
    agentd.onStopped((s) => heard.push(s))

    const summary = agentd.stopAll()
    expect(summary).toEqual({ turn: false, approvals: 1, handoffs: 1, requests: 2, tasks: 1 })
    expect(heard).toEqual([summary])
    expect(agentd.pending()).toEqual([])
    await expect(handed).resolves.toEqual({ outcome: 'cancelled' })
    expect(agentd.handoff.owner(3)).toBe('dool2')
  })

  it('aborts a running turn right away', async () => {
    const agentd = new Agentd({ brain: hangingBrain(), bridges: makeFakeBridges() })
    const sending = agentd.send('go')
    await tick()
    expect(agentd.running).toBe(true)
    expect(agentd.stopAll().turn).toBe(true)
    expect((await sending).stop).toBe('aborted')
    expect(agentd.stopAll()).toEqual({ turn: false, approvals: 0, handoffs: 0, requests: 0, tasks: 0 })
  })
})
