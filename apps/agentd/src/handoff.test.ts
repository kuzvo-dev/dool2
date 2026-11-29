import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent } from './agentd.js'
import { type HandoffCaller, type HandoffChange, HandoffController, parseRemoteInput } from './handoff.js'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** A fake browser caller: records commands, and lets a test push screencast frames. */
function fakeCaller(): HandoffCaller & {
  calls: { cmd: string; args?: Record<string, unknown> }[]
  push(tabId: number, data: string): void
} {
  const subs = new Map<number, Set<(f: { data: string; mime: string }) => void>>()
  const calls: { cmd: string; args?: Record<string, unknown> }[] = []
  return {
    calls,
    async call(cmd, args) {
      calls.push({ cmd, ...(args ? { args } : {}) })
      if (cmd === 'screenshot') return { data: 'SHOT' }
      return {}
    },
    onScreencastFrame(tabId, cb) {
      const set = subs.get(tabId) ?? new Set()
      set.add(cb)
      subs.set(tabId, set)
      return () => set.delete(cb)
    },
    push(tabId, data) {
      for (const cb of subs.get(tabId) ?? []) cb({ data, mime: 'image/jpeg' })
    },
  }
}

/** Fake bridges whose page reports it works in tab 7 and records the acting calls that really ran. */
function bridgesOnTab7() {
  const base = makeFakeBridges()
  const ran: string[] = []
  const page = {
    ...base.page,
    currentTab: () => 7,
    async click(ref: string) {
      ran.push(`click ${ref}`)
    },
  }
  return { bridges: { ...base, page }, ran }
}

describe('HandoffController (ADR 0056)', () => {
  it('a handed-over tab refuses Dool2 acting calls with a clear result; Done gives it back', async () => {
    const h = new HandoffController()
    const { bridges, ran } = bridgesOnTab7()
    const guarded = h.guardBridges(bridges)
    const changes: HandoffChange['type'][] = []
    h.onChange((c) => changes.push(c.type))

    expect(h.owner(7)).toBe('dool2')
    const ended = h.begin({ tabId: 7, reason: 'Solve the robot check', why: 'captcha' })
    expect(h.owner(7)).toBe('handedToPerson')
    await expect(guarded.page.click('e1')).rejects.toThrow(/person is using this tab now/)
    await expect(guarded.page.goto('https://x.test')).rejects.toThrow(/person is using this tab now/)
    await expect(guarded.page.fetch('/api', { method: 'POST' })).rejects.toThrow(/person is using/)
    await expect(guarded.vault.fillLogin('v1')).rejects.toThrow(/person is using/)
    // Reads still work
    await expect(guarded.page.snapshot()).resolves.toBeDefined()
    await expect(guarded.page.fetch('/api')).resolves.toBeDefined()
    expect(ran).toEqual([])

    expect(h.claim(7)).toBe(true)
    expect(h.owner(7)).toBe('person')
    expect(h.done(7, 'phone')).toBe(true)
    await expect(ended).resolves.toEqual({ outcome: 'done', by: 'phone' })
    expect(h.owner(7)).toBe('dool2')
    await guarded.page.click('e1')
    expect(ran).toEqual(['click e1'])
    expect(changes).toEqual(['start', 'owner', 'end'])
    expect(h.done(7, 'phone')).toBe(false)
  })

  it('input reaches only a handed-over tab, as a checked remote command', async () => {
    const caller = fakeCaller()
    const h = new HandoffController({ caller })
    expect(await h.input(7, { action: 'tap', x: 0.5, y: 0.5 })).toEqual({
      ok: false,
      reason: 'not-handed-over',
    })
    void h.begin({ tabId: 7, reason: 'Verify', why: 'identity' })
    expect(await h.input(7, { action: 'tap', x: 5, y: 0.5 })).toEqual({ ok: false, reason: 'invalid' })
    expect(await h.input(7, { action: 'eval', code: 'x' })).toEqual({ ok: false, reason: 'invalid' })
    expect(await h.input(7, { action: 'tap', x: 0.5, y: 0.25 })).toEqual({ ok: true })
    expect(caller.calls.at(-1)).toEqual({ cmd: 'remote', args: { tabId: 7, action: 'tap', x: 0.5, y: 0.25 } })
    // Acting took the tab
    expect(h.owner(7)).toBe('person')
    expect(await h.input(8, { action: 'text', text: 'a' })).toEqual({ ok: false, reason: 'not-handed-over' })
  })

  it('a viewer gets rate-limited screencast frames, then null when the hand-off ends', async () => {
    let clock = 1_000
    const caller = fakeCaller()
    const h = new HandoffController({ caller, now: () => clock, minFrameMs: 200 })
    expect(await h.watch(7, () => {})).toBeUndefined()
    void h.begin({ tabId: 7, reason: 'Solve it', why: 'captcha' })
    const got: (string | null)[] = []
    const stop = await h.watch(7, (f) => got.push(f ? f.data : null))
    expect(stop).toBeDefined()
    expect(caller.calls.some((c) => c.cmd === 'screencast' && c.args?.action === 'start')).toBe(true)
    caller.push(7, 'F1')
    clock += 50
    caller.push(7, 'F2') // inside the 200 ms window: dropped
    clock += 200
    caller.push(7, 'F3')
    // The pull path returns the latest frame
    expect((await h.frame(7))?.data).toBe('F3')
    h.done(7, 'pc')
    expect(got).toEqual(['F1', 'F3', null])
    expect(caller.calls.some((c) => c.cmd === 'screencast' && c.args?.action === 'stop')).toBe(true)
    expect(await h.frame(7)).toBeUndefined()
  })

  it('cancelAll and an aborted signal end hand-offs as cancelled', async () => {
    const h = new HandoffController()
    const a = h.begin({ tabId: 1, reason: 'a', why: 'captcha' })
    const ac = new AbortController()
    const b = h.begin({ tabId: 2, reason: 'b', why: 'identity', signal: ac.signal })
    ac.abort()
    await expect(b).resolves.toEqual({ outcome: 'cancelled' })
    expect(h.cancelAll()).toBe(1)
    await expect(a).resolves.toEqual({ outcome: 'cancelled' })
    expect(h.active()).toEqual([])
  })

  it('parseRemoteInput keeps only the four input shapes', () => {
    expect(parseRemoteInput({ action: 'key', key: 'Enter' })).toEqual({ action: 'key', key: 'Enter' })
    expect(parseRemoteInput({ action: 'scroll', dy: -1 })).toEqual({ action: 'scroll', dy: -1 })
    expect(parseRemoteInput({ action: 'text', text: '' })).toBeUndefined()
    expect(parseRemoteInput({ action: 'scroll', dy: 0 })).toBeUndefined()
    expect(parseRemoteInput(null)).toBeUndefined()
  })
})

describe('Agentd hands a CAPTCHA / identity step to the person', () => {
  it('an ask with reason captcha hands the current tab over, waits for Done, then the turn resumes', async () => {
    const { bridges } = bridgesOnTab7()
    const brain = scriptedBrain([
      [
        {
          kind: 'tool_call',
          call: {
            id: 'a1',
            name: 'ask',
            args: { question: 'Please solve the robot check', reason: 'captcha' },
          },
        },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [
        { kind: 'text', text: 'Thanks, carrying on.' },
        { kind: 'turn_end', stop: 'done' },
      ],
    ])
    const agentd = new Agentd({ brain, bridges })
    const events: AgentdEvent[] = []
    const sending = agentd.send('book it', { onEvent: (e) => events.push(e) })
    for (let i = 0; i < 5; i++) await tick()
    expect(agentd.handoff.owner(7)).toBe('handedToPerson')
    expect(events.find((e) => e.type === 'handoff')).toMatchObject({
      type: 'handoff',
      state: 'start',
      tabId: 7,
      why: 'captcha',
      reason: 'Please solve the robot check',
    })
    expect(agentd.running).toBe(true)
    agentd.handoff.done(7, 'phone')
    const result = await sending
    expect(result.stop).toBe('done')
    const askResult = result.transcript.find((t) => t.kind === 'tool_result' && t.result.id === 'a1')
    expect(askResult?.kind === 'tool_result' && askResult.result.content).toMatch(/pressed Done on the phone/)
    expect(events.some((e) => e.type === 'handoff' && e.state === 'end' && e.outcome === 'done')).toBe(true)
  })

  it('a plain question is not a hand-off, and stopping the turn cancels a hand-off', async () => {
    const { bridges } = bridgesOnTab7()
    const brain = scriptedBrain([
      [
        {
          kind: 'tool_call',
          call: { id: 'q', name: 'ask', args: { question: 'Which date?', reason: 'needs_person' } },
        },
        {
          kind: 'tool_call',
          call: { id: 'c', name: 'ask', args: { question: 'Verify it is you', reason: 'identity' } },
        },
        { kind: 'turn_end', stop: 'tool' },
      ],
    ])
    const agentd = new Agentd({ brain, bridges })
    const events: AgentdEvent[] = []
    const sending = agentd.send('go', { onEvent: (e) => events.push(e) })
    for (let i = 0; i < 5; i++) await tick()
    expect(events.filter((e) => e.type === 'handoff')).toHaveLength(1)
    agentd.abort()
    const result = await sending
    expect(result.stop).toBe('aborted')
    expect(agentd.handoff.active()).toEqual([])
    expect(events.some((e) => e.type === 'handoff' && e.outcome === 'cancelled')).toBe(true)
  })
})
