import { type ActionEnvelope, envelopeHash } from '@dool2/approvals'
import type { HostBridges, PageSnapshot, VaultItemSummary } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn } from './engine.js'
import { scriptedBrain } from './scripted-brain.js'

// One labeled pay button at ref pay1. `clicks` records which refs actually ran, so a test can prove whether the gate
// let the click through.
function makePayBridges(
  name = 'Pay 50,000 won',
  url = 'https://shop.example.com/checkout',
): HostBridges & {
  clicks: string[]
} {
  const clicks: string[] = []
  const snapshot: PageSnapshot = { url, title: 'Checkout', nodes: [{ ref: 'pay1', role: 'button', name }] }
  return {
    clicks,
    page: {
      async snapshot() {
        return snapshot
      },
      async fetch() {
        return { status: 200, headers: {}, body: '' }
      },
      async goto() {},
      async click(ref: string) {
        clicks.push(ref)
      },
      async type() {},
      async press() {},
    },
    vault: {
      async listItems(): Promise<VaultItemSummary[]> {
        return []
      },
      async fillLogin() {},
      async fillTotp() {},
    },
    pc: {
      async snapshot() {
        return { app: 'none', nodes: [] }
      },
      async launch() {},
      async click() {},
      async type() {},
    },
    fs: {
      async read() {
        return ''
      },
      async list() {
        return []
      },
      async write() {},
    },
  }
}

const oneClick = [
  {
    kind: 'tool_call' as const,
    call: {
      id: 'c1',
      name: 'code' as const,
      args: { code: 'await page.snapshot(); await page.click("pay1")' },
    },
  },
  { kind: 'turn_end' as const, stop: 'tool' as const },
]
const twoClicks = [
  {
    kind: 'tool_call' as const,
    call: {
      id: 'c1',
      name: 'code' as const,
      args: { code: 'await page.snapshot(); await page.click("pay1"); await page.click("pay1")' },
    },
  },
  { kind: 'turn_end' as const, stop: 'tool' as const },
]

const done = [{ kind: 'turn_end' as const, stop: 'done' as const }]

/** Run the first turn: the pay click is gated, and the engine issues the envelope the phone would sign. */
async function firstTurn(): Promise<ActionEnvelope> {
  const result = await runTurn(
    { brain: scriptedBrain([oneClick, done]), bridges: makePayBridges(), level: 'ask', now: () => 1_000 },
    { message: 'buy it' },
  )
  const env = result.approvals[0]?.envelope
  if (!env) throw new Error('expected an approval')
  return env
}

describe('the resume-after-signature seam in runTurn', () => {
  it('a gated pay surfaces approvalNeeded with an envelope bound to the live target, issued on the clock', async () => {
    const bridges = makePayBridges()
    const result = await runTurn(
      {
        brain: scriptedBrain([oneClick, done]),
        bridges,
        level: 'ask',
        now: () => 1_000,
        approvalTtlMs: 60_000,
      },
      { message: 'buy it' },
    )
    expect(bridges.clicks).not.toContain('pay1') // it did not run
    expect(result.approvals).toHaveLength(1)
    const [outcome] = result.approvals
    expect(outcome?.status).toBe('approvalNeeded')
    expect(outcome && envelopeHash(outcome.envelope)).toBe(outcome?.hash)
    expect(outcome?.envelope).toMatchObject({
      tier: 'pay',
      amountKrw: 50_000,
      origin: 'https://shop.example.com',
      provenance: 'page',
      issuedAt: 1_000,
      expiresAt: 61_000,
    })
    expect(outcome?.envelope.target).toContain('Pay 50,000 won')
    expect(result.consumedApprovals).toHaveLength(0)
  })

  it('the approved action runs when the live action still binds to the envelope', async () => {
    const approved = await firstTurn()
    const bridges = makePayBridges()
    const result = await runTurn(
      { brain: scriptedBrain([oneClick, done]), bridges, level: 'ask', approved: [approved] },
      { message: 'buy it' },
    )
    expect(bridges.clicks).toContain('pay1')
    expect(result.approvals).toHaveLength(0)
    expect(result.gateDecisions[0]).toMatchObject({ decision: 'run', reason: 'approved', allowed: true })
    expect(result.consumedApprovals).toEqual([envelopeHash(approved)])
  })

  it('refuses when the page swapped the button or the origin after approval', async () => {
    const approved = await firstTurn()
    for (const bridges of [
      makePayBridges('Pay 90,000 won'),
      makePayBridges('Pay 50,000 won', 'https://evil.example.com/checkout'),
    ]) {
      const result = await runTurn(
        { brain: scriptedBrain([oneClick, done]), bridges, level: 'ask', approved: [approved] },
        { message: 'buy it' },
      )
      expect(bridges.clicks).toEqual([])
      expect(result.consumedApprovals).toEqual([])
      expect(result.approvals[0]?.reason).toMatch(/^mismatch: /)
      const shown = result.transcript.find((t) => t.kind === 'tool_result')
      expect(shown?.kind === 'tool_result' ? shown.result.content : '').toMatch(
        /no longer matches the action approved/,
      )
    }
  })

  it('is single-use within the turn: the second identical action pauses again', async () => {
    const approved = await firstTurn()
    const bridges = makePayBridges()
    const result = await runTurn(
      { brain: scriptedBrain([twoClicks, done]), bridges, level: 'ask', approved: [approved] },
      { message: 'buy it twice' },
    )
    expect(bridges.clicks).toEqual(['pay1'])
    expect(result.consumedApprovals).toEqual([envelopeHash(approved)])
    expect(result.approvals).toHaveLength(1)
  })
})
