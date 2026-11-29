// A per-turn `level` may only make a turn stricter than the session level (ADR 0047). Raising autonomy is
// setLevel()'s job, and full-auto there needs a phone-signed consent; a turn option must not route around that.

import { scriptedBrain, type TurnEvent } from '@dool2/engine'
import { type HostBridges, makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { type RunningHttpServer, startHttpServer } from './http.js'
import { MerchantMemory } from './merchants.js'

function payBridges(): HostBridges {
  const fake = makeFakeBridges()
  fake.page.snapshot = async (): Promise<PageSnapshot> => ({
    url: 'https://shop-a.example.com/checkout',
    title: 'Checkout',
    nodes: [{ ref: 'e2', role: 'button', name: 'Pay 5,000 won' }],
  })
  return fake
}

const payRounds = (): TurnEvent[][] => [
  [
    {
      kind: 'tool_call',
      call: { id: 'c1', name: 'code', args: { code: 'await page.snapshot(); await page.click("e2")' } },
    },
    { kind: 'turn_end', stop: 'tool' },
  ],
  [{ kind: 'turn_end', stop: 'done' }],
]

function makeAgentd(level: 'ask' | 'auto' = 'ask'): Agentd {
  return new Agentd({
    brain: scriptedBrain(payRounds()),
    bridges: payBridges(),
    level,
    spendingCap: { amountKrw: 100_000, period: 'day' },
    merchants: new MerchantMemory(['shop-a.example.com']),
  })
}

let running: RunningHttpServer | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

describe('per-turn level is lower-only', () => {
  it('send({ level: "full" }) on an ask session still asks for a signature (no consent bypass)', async () => {
    const agentd = makeAgentd('ask')
    const result = await agentd.send('pay', { url: 'https://shop-a.example.com/checkout', level: 'full' })
    expect(result.gateDecisions.find((g) => g.tier === 'pay')?.decision).toBe('sign')
    expect(result.approvalsNeeded).toHaveLength(1)
    expect(agentd.spending().spentThisPeriod).toBe(0)
    expect(agentd.level).toBe('ask')
  })

  it('a stricter per-turn level still applies (auto session, ask turn)', async () => {
    const agentd = new Agentd({
      brain: scriptedBrain(payRounds()),
      bridges: payBridges(),
      level: 'auto',
      classify: () => ({ tier: 'contact' }),
    })
    const result = await agentd.send('message them', { level: 'ask' })
    // auto would route contact to the reviewer; ask makes it a signature
    expect(result.gateDecisions.find((g) => g.tier === 'contact')?.decision).toBe('sign')
  })

  it('POST /message { level: "full" } cannot raise the turn above the session level', async () => {
    const agentd = makeAgentd('ask')
    running = await startHttpServer({ agentd, token: 'tok' })
    const res = await fetch(`${running.url}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
      body: JSON.stringify({ message: 'pay', url: 'https://shop-a.example.com/checkout', level: 'full' }),
    })
    const text = await res.text()
    expect(text).toContain('"type":"approvalNeeded"')
    expect(text).not.toContain('"decision":"notify"')
    expect(agentd.spending().spentThisPeriod).toBe(0)
  })
})
