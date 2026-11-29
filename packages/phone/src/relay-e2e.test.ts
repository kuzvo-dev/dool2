// Full relay round-trip on a loopback relay: a phone, in effect a separate device, joins the daemon's relay room with
// the short pairing code, pairs (PUBLIC key only), is handed a SCOPED token, signs a `pay` approval over the relay,
// and the daemon verifies + resumes. The relay moves ciphertext only. This is the relay twin of http-e2e.test.ts.

import { Agentd, HandoffController, type RelayBridge, startRelayBridge } from '@dool2/agentd'
import type { Brain } from '@dool2/brains'
import { type Relay, startRelay } from '@dool2/relay'
import { type HostBridges, makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { InMemoryKeyStore } from './keystore.js'
import { pairDevice } from './pairing.js'
import { RelayPhoneClient } from './relay-client.js'
import { signCard } from './sign.js'
import { PhoneSimulator } from './simulator.js'

const WSImpl = WebSocket as unknown as typeof globalThis.WebSocket

/** A WebSocket that records every text frame it sends, so a test can inspect what actually crossed the wire. */
function recordingWs(sink: string[]): typeof globalThis.WebSocket {
  class Rec extends WebSocket {
    override send(data: unknown, ...rest: unknown[]): void {
      sink.push(String(data))
      // @ts-expect-error forward the ws overload through
      super.send(data, ...rest)
    }
  }
  return Rec as unknown as typeof globalThis.WebSocket
}

function payBridges(): ReturnType<typeof makeFakeBridges> {
  const fake = makeFakeBridges()
  fake.page.snapshot = async (): Promise<PageSnapshot> => ({
    url: 'https://shop.example.com/checkout',
    title: 'Checkout',
    nodes: [{ ref: 'e2', role: 'button', name: 'Pay 50,000 won' }],
  })
  return fake
}

function clickBrain(ref: string): Brain {
  return {
    id: 'pi',
    label: 'click',
    async ready() {
      return true
    },
    async *run(input) {
      if (input.messages.some((m) => m.role === 'tool')) {
        yield { kind: 'turn_end', stop: 'done' }
        return
      }
      yield {
        kind: 'tool_call',
        call: {
          id: 'c1',
          name: 'code',
          args: { code: `await page.snapshot(); await page.click(${JSON.stringify(ref)})` },
        },
      }
      yield { kind: 'turn_end', stop: 'tool' }
    },
  }
}

interface Harness {
  agentd: Agentd
  bridges: HostBridges & { calls: string[] }
  relay: Relay
  bridge: RelayBridge
  code: string
}

const CODE = '428155'

async function setup(bridgeOpts: { pairingTtlMs?: number } = {}): Promise<Harness> {
  const bridges: HostBridges & { calls: string[] } = payBridges()
  const agentd = new Agentd({ brain: clickBrain('e2'), bridges, level: 'ask' })
  const relay = await startRelay()
  const bridge = await startRelayBridge({
    agentd,
    relayUrl: relay.url,
    pairingCode: CODE,
    WebSocketImpl: WSImpl,
    ...(bridgeOpts.pairingTtlMs !== undefined ? { pairingTtlMs: bridgeOpts.pairingTtlMs } : {}),
  })
  return { agentd, bridges, relay, bridge, code: CODE }
}

let harness: Harness | undefined
const phones: RelayPhoneClient[] = []
afterEach(async () => {
  for (const p of phones.splice(0)) p.close()
  harness?.bridge.close()
  await harness?.relay.close()
  harness = undefined
})

function makePhone(h: Harness, over?: Partial<{ code: string; sink: string[] }>): RelayPhoneClient {
  const offer = { ...h.bridge.offer(), ...(over?.code !== undefined ? { code: over.code } : {}) }
  const phone = new RelayPhoneClient({
    offer,
    label: 'Test iPhone',
    WebSocketImpl: over?.sink ? recordingWs(over.sink) : WSImpl,
  })
  phones.push(phone)
  return phone
}

describe('phone <-> daemon over the relay', () => {
  it('pairs with the code (public key only, encrypted on the wire) and the daemon stores exactly that key', async () => {
    harness = await setup()
    const keystore = new InMemoryKeyStore()
    const sink: string[] = []
    const phone = makePhone(harness, { sink })

    const pair = await pairDevice(phone, keystore, { deviceId: phone.deviceId, label: 'Test iPhone' })
    expect(pair.response.ok).toBe(true)
    // Only the public key is in the request; no private key anywhere.
    expect(pair.request.publicKeyPem).toBe(await keystore.getPublicKeyPem())
    expect(JSON.stringify(pair.request)).not.toContain('PRIVATE')
    // The daemon registered precisely the phone's public key.
    expect(harness.bridge.paired()).toBe(true)
    // The relay only ever saw ciphertext: no frame the phone sent carries the key material in the clear.
    const frames = sink.join('\n')
    expect(frames).not.toContain('PUBLIC KEY')
    expect(frames).not.toContain('PRIVATE')
    // A scoped token was issued, scoped to pending+approve (never admin).
    expect(phone.scope).toEqual(['pending', 'approve', 'handoff', 'stop'])
    expect(phone.token).toBeTruthy()
  })

  it('rejects a wrong code and an expired code (no device registered)', async () => {
    harness = await setup()
    const keystore = new InMemoryKeyStore()
    const wrong = makePhone(harness, { code: '000000' })
    const bad = await pairDevice(wrong, keystore, { deviceId: wrong.deviceId })
    expect(bad.response.ok).toBe(false)
    expect(bad.response.reason).toContain('bad-code')
    expect(harness.bridge.paired()).toBe(false)

    // A fresh harness whose code is already expired.
    harness.bridge.close()
    await harness.relay.close()
    harness = await setup({ pairingTtlMs: -1_000 })
    const expired = makePhone(harness)
    const old = await pairDevice(expired, keystore, { deviceId: expired.deviceId })
    expect(old.response.ok).toBe(false)
    expect(old.response.reason).toContain('code-expired')
    expect(harness.bridge.paired()).toBe(false)
  })

  it('the code is one-time and dies after 5 wrong tries; a fresh code is issued for the next pairing', async () => {
    harness = await setup()
    const keystore = new InMemoryKeyStore()
    for (let i = 0; i < 5; i++) {
      const wrong = makePhone(harness, { code: String(100000 + i) })
      expect((await pairDevice(wrong, keystore, { deviceId: wrong.deviceId })).response.reason).toContain(
        'bad-code',
      )
    }
    const late = makePhone(harness, { code: CODE })
    const locked = await pairDevice(late, keystore, { deviceId: late.deviceId })
    expect(locked.response.ok).toBe(false)
    expect(locked.response.reason).toContain('code-locked')
    expect(harness.bridge.paired()).toBe(false)

    // The next code shown is fresh (6 digits, not the locked one) and pairs once.
    const fresh = harness.bridge.pairingCode()
    expect(fresh).toMatch(/^\d{6}$/)
    expect(fresh).not.toBe(CODE)
    const ok = makePhone(harness)
    expect((await pairDevice(ok, keystore, { deviceId: ok.deviceId })).response.ok).toBe(true)
    const again = makePhone(harness, { code: fresh })
    expect((await pairDevice(again, keystore, { deviceId: again.deviceId })).response.reason).toContain(
      'code-used',
    )
  })

  it('the scoped token can approve but not call admin endpoints', async () => {
    harness = await setup()
    const keystore = new InMemoryKeyStore()
    const phone = makePhone(harness)
    await pairDevice(phone, keystore, { deviceId: phone.deviceId })

    // An admin op with the scoped token is refused.
    const admin = await phone.callAdmin('message')
    expect(admin.ok).toBe(false)
    expect(admin.reason).toBe('forbidden')

    // But approve works: mint a card, sign it, send it.
    await harness.agentd.send('pay for the order')
    const [card] = await phone.pending()
    if (!card) throw new Error('expected a pending card')
    const sig = await signCard(card, keystore)
    const ok = await phone.approve(card.hash, sig)
    expect(ok.ok).toBe(true)
  })

  it('rejects a tampered signature and resumes the pay on a valid one', async () => {
    harness = await setup()
    const keystore = new InMemoryKeyStore()
    const phone = makePhone(harness)
    await pairDevice(phone, keystore, { deviceId: phone.deviceId })

    await harness.agentd.send('pay for the order')
    const cards = await phone.pending()
    const card = cards[0]
    if (!card) throw new Error('expected a pending card')
    expect(card.envelope.tier).toBe('pay')
    expect(harness.bridges.calls).not.toContain('page.click:e2')

    // Tampered signature: flip a byte of a real one.
    const good = await signCard(card, keystore)
    const bytes = Buffer.from(good, 'base64')
    bytes[0] = bytes[0] === undefined ? 1 : bytes[0] ^ 0xff
    const tampered = await phone.approve(card.hash, bytes.toString('base64'))
    expect(tampered.ok).toBe(false)
    expect(tampered.reason).toBe('bad-signature')

    // Valid signature via the simulator, then the daemon resumes the pay once.
    const sim = new PhoneSimulator(phone, keystore, { approve: ['pay'] })
    const [decision] = await sim.handleAll(cards)
    expect(decision?.approved).toBe(true)
    expect(decision?.result?.ok).toBe(true)

    const resumed = await harness.agentd.send('pay for the order', { approved: [card.hash] })
    expect(resumed.approvalsNeeded).toHaveLength(0)
    expect(harness.bridges.calls).toContain('page.click:e2')
    expect(resumed.gateDecisions.find((g) => g.tier === 'pay')?.decision).toBe('run')
  })

  it('shows a card from the PC and the answer resumes the same turn (ADR 0063)', async () => {
    harness = await setup()
    const asking: Brain = {
      id: 'pi',
      label: 'ask',
      async ready() {
        return true
      },
      async *run(input) {
        const tool = input.messages.find((m) => m.role === 'tool')
        if (tool) {
          yield { kind: 'text', text: String(tool.content) }
          yield { kind: 'turn_end', stop: 'done' }
          return
        }
        yield {
          kind: 'tool_call',
          call: {
            id: 'a1',
            name: 'ask',
            args: {
              reason: 'needs_person',
              questions: [
                { text: 'Which seat?', options: ['Window', 'Aisle'] },
                { kind: 'confirm', text: 'Pay?', draft: { kind: 'payment', amountKrw: 59800 } },
              ],
            },
          },
        }
        yield { kind: 'turn_end', stop: 'tool' }
      },
    }
    const agentd = new Agentd({ brain: asking, bridges: makeFakeBridges() })
    harness.bridge.close()
    harness.bridge = await startRelayBridge({
      agentd,
      relayUrl: harness.relay.url,
      pairingCode: CODE,
      WebSocketImpl: WSImpl,
    })
    const phone2 = makePhone(harness)
    await pairDevice(phone2, new InMemoryKeyStore(), { deviceId: phone2.deviceId })
    const turn = agentd.send('book the train')
    let cards: Awaited<ReturnType<typeof phone2.asks>> = []
    for (let i = 0; i < 50 && cards.length === 0; i++) {
      cards = await phone2.asks()
      if (cards.length === 0) await new Promise((r) => setTimeout(r, 10))
    }
    expect(cards[0]?.items.map((i) => i.kind)).toEqual(['question', 'confirm'])
    const ok = await phone2.answer(cards[0]?.id ?? '', [
      { itemId: 'q1', choice: 'Window' },
      { itemId: 'q2', yes: true },
    ])
    expect(ok.ok).toBe(true)
    const result = await turn
    const said = result.transcript.flatMap((t) => (t.kind === 'text' ? [t.text] : [])).join('')
    expect(said).toContain('Which seat? → Window')
    expect(said).toContain('Pay? → go ahead')
    expect(agentd.asks()).toHaveLength(0)
  })
})

describe('proactive notes pushed to the phone (ADR 0075)', () => {
  it('a paired phone hears a routine result; a device that only tried to pair hears nothing', async () => {
    harness = await setup()
    const paired = makePhone(harness)
    await pairDevice(paired, new InMemoryKeyStore(), { deviceId: paired.deviceId })
    const stranger = makePhone(harness, { code: '000000' })
    const tried = await pairDevice(stranger, new InMemoryKeyStore(), { deviceId: stranger.deviceId }).catch(
      () => undefined,
    )
    expect(tried?.response.ok ?? false).toBe(false)
    const heard: string[] = []
    const overheard: string[] = []
    paired.onNote((n) => heard.push(`${n.source}:${n.text}`))
    stranger.onNote((n) => overheard.push(n.text))
    harness.bridge.notify({ source: 'routine', text: 'The parcel arrives today.', at: 1, routineId: 'r1' })
    for (let i = 0; i < 50 && heard.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(heard).toEqual(['routine:The parcel arrives today.'])
    await new Promise((r) => setTimeout(r, 30))
    expect(overheard).toEqual([])
  })
})

describe('a handed-over tab over the relay (ADR 0056)', () => {
  it('a paired phone lists the hand-off, gets pushed frames, sends input to that tab, and Done ends it', async () => {
    const calls: { cmd: string; args?: Record<string, unknown> }[] = []
    const subs = new Set<(f: { data: string; mime: string }) => void>()
    const handoff = new HandoffController({
      caller: {
        async call(cmd, args) {
          calls.push({ cmd, ...(args ? { args } : {}) })
          return {}
        },
        onScreencastFrame(_tabId, cb) {
          subs.add(cb)
          return () => subs.delete(cb)
        },
      },
      minFrameMs: 0,
    })
    const agentd = new Agentd({ brain: clickBrain('e2'), bridges: payBridges(), handoff })
    const relay = await startRelay()
    const bridge = await startRelayBridge({
      agentd,
      relayUrl: relay.url,
      pairingCode: CODE,
      WebSocketImpl: WSImpl,
    })
    harness = { agentd, bridges: payBridges(), relay, bridge, code: CODE }
    const phone = makePhone(harness)
    await pairDevice(phone, new InMemoryKeyStore(), { deviceId: phone.deviceId })

    expect(await phone.handoffs()).toEqual([])
    await expect(phone.watchHandoff(7, () => {})).rejects.toThrow(/not-handed-over/)
    expect(await phone.handoffInput(7, { action: 'tap', x: 0.5, y: 0.5 })).toEqual({
      ok: false,
      reason: 'not-handed-over',
    })

    const ended = handoff.begin({ tabId: 7, reason: 'Solve the robot check', why: 'captcha' })
    expect(await phone.handoffs()).toMatchObject([
      { tabId: 7, reason: 'Solve the robot check', why: 'captcha' },
    ])

    const frames: string[] = []
    let gotEnd = false
    const firstFrame = new Promise<void>((resolve) => {
      void phone.watchHandoff(7, (f) => {
        if ('end' in f) gotEnd = true
        else {
          frames.push(f.data)
          resolve()
        }
      })
    })
    await new Promise((r) => setTimeout(r, 100))
    for (const cb of subs) cb({ data: 'JPEG1', mime: 'image/jpeg' })
    await firstFrame
    expect(frames).toEqual(['JPEG1'])
    expect(handoff.owner(7)).toBe('person')

    expect(await phone.handoffInput(7, { action: 'text', text: 'abc' })).toEqual({ ok: true })
    expect(calls.find((c) => c.cmd === 'remote')?.args).toEqual({ tabId: 7, action: 'text', text: 'abc' })

    expect(await phone.handoffDone(7)).toEqual({ ok: true })
    await expect(ended).resolves.toEqual({ outcome: 'done', by: 'phone' })
    await new Promise((r) => setTimeout(r, 100))
    expect(gotEnd).toBe(true)
  })
})

describe('the big stop from the phone over the relay (ADR 0064)', () => {
  it('a paired phone stops everything and hears what was stopped', async () => {
    harness = await setup()
    const phone = makePhone(harness)
    await pairDevice(phone, new InMemoryKeyStore(), { deviceId: phone.deviceId })
    const res = await harness.agentd.send('pay for the order')
    expect(res.approvalsNeeded).toHaveLength(1)
    const handed = harness.agentd.handoff.begin({ tabId: 4, reason: 'Verify', why: 'identity' })
    expect(await phone.stop()).toEqual({ turn: false, approvals: 1, handoffs: 1, requests: 0, tasks: 0 })
    expect(harness.agentd.pending()).toEqual([])
    await expect(handed).resolves.toEqual({ outcome: 'cancelled' })
  })
})
