// v1-compat phone link (legacy-phone.ts): the already-shipped Capacitor phone app pairs and signs approvals against
// the v2 daemon over the SAME relay envelopes (e2e.ts seal/open) and message shapes it uses on origin/main — here fed
// straight into LegacyPhoneLink.handle() so the test is deterministic (the relay transport, LinkClient, is identical
// and already covered by relay-e2e.test.ts). It proves: a v1 phone pairs and the daemon registers its RAW Ed25519
// device key; a `decide` signed with a P-256 secure-chip key over approvalSignText verifies and resumes the real
// gated action; a tampered P-256 signature is rejected; the Ed25519 pairing-key fallback verifies; and the untouched
// Ed25519-over-hash verifyApproval path still works.

import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { envelopeForAction, generateDeviceKeyPair, signApproval, verifyApproval } from '@dool2/approvals'
import type { Brain } from '@dool2/brains'
import { scriptedBrain } from '@dool2/engine'
import type { ApprovalView, DaemonStreamEvent, DeviceChangeView, PcToPhone, PhoneToPc } from '@dool2/protocol'
import type { ConnectCard } from '@dool2/protocol/connect'
import {
  type DeviceKeys,
  type Envelope,
  generateDevice,
  LINK_VERSION,
  linkKey,
  open,
  seal,
  signText,
} from '@dool2/protocol/e2e'
import {
  approvalSignText,
  approveKeysSignText,
  autoApproveSignText,
  capSignText,
  deviceChangeSignText,
  levelSignText,
  payMethodsSignText,
  resetSignText,
} from '@dool2/protocol/link'
import { makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { beforeEach, describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent, type SendOptions, type SendResult } from './agentd.js'
import { HandoffController } from './handoff.js'
import { LegacyPhoneLink } from './legacy-phone.js'

const SECRET = 'pairing-secret-fixture-24bytes!'

/** Fake bridges whose checkout page offers one pay button, so a turn produces a `pay` approval card. */
function payBridges(): ReturnType<typeof makeFakeBridges> {
  const fake = makeFakeBridges()
  fake.page.snapshot = async (): Promise<PageSnapshot> => ({
    url: 'https://shop.example.com/checkout',
    title: 'Checkout',
    nodes: [{ ref: 'e2', role: 'button', name: 'Pay 50,000 won' }],
  })
  return fake
}

/** A one-tool brain: first turn clicks the ref (a `pay`), second turn ends. Mirrors relay-e2e.test.ts. */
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

/** base64url of a public key's SPKI DER — the form the v1 phone sends its secure-chip approval keys in. */
function spkiB64u(pub: KeyObject): string {
  return pub.export({ type: 'spki', format: 'der' }).toString('base64url')
}

/** A v1-shaped phone driven straight against a LegacyPhoneLink over real sealed envelopes. */
class V1Phone {
  keys!: DeviceKeys
  private key!: Awaited<ReturnType<typeof linkKey>>
  private seq = 0
  readonly outbox: Envelope[] = []
  /** Checks waiting for a message to land (see {@link V1Phone.waitFor}); each runs on every delivery. */
  private readonly waiters = new Set<() => Promise<void>>()
  /** The P-256 secure-chip keys (plain signs now; pay signs after the phone lock). */
  readonly plain = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  readonly pay = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

  constructor(
    private readonly link: LegacyPhoneLink,
    private readonly pcId: string,
    private readonly pcBoxPub: string,
  ) {}

  async init(): Promise<void> {
    this.keys = await generateDevice(false)
    this.key = await linkKey(this.keys.boxPriv, this.pcBoxPub, [this.keys.id, this.pcId])
  }

  /** Seal a v1 message and hand it to the daemon-side link, exactly as the relay would deliver it. */
  private async up(kind: PhoneToPc['kind'], body: PhoneToPc, pub?: string): Promise<void> {
    this.seq += 1
    const header = {
      v: LINK_VERSION,
      from: this.keys.id,
      to: this.pcId,
      kind,
      seq: this.seq,
      ...(pub ? { pub } : {}),
    }
    await this.link.handle(await seal(this.key, header, body))
  }

  /** The link's send hook: capture the envelope and wake every waiter. */
  deliver(env: Envelope): void {
    this.outbox.push(env)
    for (const check of this.waiters) void check()
  }

  /**
   * Resolve with the first received message that matches, as soon as it lands (no fixed sleep or poll budget, so a
   * slow machine only makes it later, never fail). The test's own timeout bounds the wait.
   */
  waitFor<T extends PcToPhone>(match: (m: PcToPhone) => m is T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const check = async (): Promise<void> => {
        try {
          const found = (await this.received()).find(match)
          if (found && this.waiters.delete(check)) resolve(found)
        } catch (e) {
          this.waiters.delete(check)
          reject(e)
        }
      }
      this.waiters.add(check)
      void check()
    })
  }

  /** Open every daemon→phone envelope captured so far (the link pushes raw envelopes into outbox synchronously). */
  async received(): Promise<PcToPhone[]> {
    return Promise.all(this.outbox.map((env) => open<PcToPhone>(this.key, env)))
  }

  async pair(secret: string = SECRET): Promise<void> {
    await this.up(
      'pair',
      { kind: 'pair', secret, signPub: this.keys.signPub, name: 'Test iPhone' },
      this.keys.boxPub,
    )
  }

  async hello(): Promise<void> {
    await this.up('hello', { kind: 'hello' })
  }

  /** Send a chat message, as the shipped app does from its composer (apps/phone ask.ts). */
  async ask(text: string): Promise<void> {
    await this.up('ask', { kind: 'ask', text })
  }

  /** Fetch the conversation history, as the app does on connect and resync. */
  async conversation(): Promise<void> {
    await this.up('conversation', { kind: 'conversation' })
  }

  /** Answer a card that asks the person (ADR 0063), as the app's ask sheet does. */
  async cardAnswer(body: Omit<Extract<PhoneToPc, { kind: 'card-answer' }>, 'kind'>): Promise<void> {
    await this.up('card-answer', { kind: 'card-answer', ...body })
  }

  /** Turn store app notifications on (or off with null), as the app's settings row does (ADR 0080). */
  async appPush(reg: { token: string; key: string } | null): Promise<void> {
    await this.up('app-push', { kind: 'app-push', reg })
  }

  /** Send any allowed v1 message (the other screens' requests). */
  async raw(body: PhoneToPc): Promise<void> {
    await this.up(body.kind, body)
  }

  async cancel(): Promise<void> {
    await this.up('conversation-cancel', { kind: 'conversation-cancel' })
  }

  /** Ask for one frame of a handed-over tab (the shipped remote screen pulls frame by frame). */
  async screen(tabId: number): Promise<void> {
    await this.up('screen', { kind: 'screen', tabId })
  }

  async remote(body: Omit<Extract<PhoneToPc, { kind: 'remote' }>, 'kind'>): Promise<void> {
    await this.up('remote', { kind: 'remote', ...body })
  }

  /** Register the P-256 secure-chip approval keys, signed with the Ed25519 pairing key (approveKeysSignText). */
  async registerApproveKeys(): Promise<void> {
    const at = Date.now()
    const keys = { plain: spkiB64u(this.plain.publicKey), pay: spkiB64u(this.pay.publicKey) }
    const sig = await signText(this.keys.signPriv, approveKeysSignText(keys, at))
    await this.up('approve-keys', { kind: 'approve-keys', plain: keys.plain, pay: keys.pay, at, sig })
  }

  /** Sign an approval's free-text string with a P-256 chip key (SHA256withECDSA → DER), as the shipped app does. */
  signP256(
    view: ApprovalView,
    decision: 'approve' | 'reject',
    which: 'pay' | 'plain',
    choice?: string,
  ): string {
    const text = approvalSignText(view, decision, choice)
    const der = createSign('SHA256')
      .update(text)
      .sign(which === 'pay' ? this.pay.privateKey : this.plain.privateKey)
    return der.toString('base64url')
  }

  /** Sign any text with a chip key, as ApproveKeyPlugin does (SHA256withECDSA → DER, base64url). */
  signChip(text: string, which: 'pay' | 'plain' = 'pay'): string {
    return createSign('SHA256')
      .update(text)
      .sign(which === 'pay' ? this.pay.privateKey : this.plain.privateKey)
      .toString('base64url')
  }

  /** Set the spending cap, chip-signed over capSignText (ADR 0079). */
  async spendingCap(
    amountKrw: number,
    period: 'day' | 'month',
    at = Date.now(),
    sig?: string,
  ): Promise<void> {
    await this.up('spending-cap', {
      kind: 'spending-cap',
      amountKrw,
      period,
      at,
      sig: sig ?? this.signChip(capSignText({ amountKrw, period }, at)),
      key: 'pay',
    })
  }

  /** Answer a device-change request, chip-signed over deviceChangeSignText (ADR 0079). */
  async deviceChange(view: DeviceChangeView, decision: 'approve' | 'reject', at = Date.now()): Promise<void> {
    await this.up('device-change', {
      kind: 'device-change',
      id: view.id,
      decision,
      at,
      sig: this.signChip(deviceChangeSignText(view.id, view.newKeyHash, decision, at)),
      key: 'pay',
    })
  }

  /** Sign an approval with the Ed25519 pairing key (the fallback the daemon accepts only with no chip keys). */
  async signEd25519(view: ApprovalView, decision: 'approve' | 'reject', choice?: string): Promise<string> {
    return signText(this.keys.signPriv, approvalSignText(view, decision, choice))
  }

  async decide(
    view: ApprovalView,
    decision: 'approve' | 'reject',
    sig: string,
    key?: 'pay' | 'plain',
    choice?: string,
  ): Promise<void> {
    await this.up('decide', {
      kind: 'decide',
      id: view.id,
      decision,
      sig,
      ...(choice ? { choice } : {}),
      ...(key ? { key } : {}),
    })
  }
}

interface Harness {
  agentd: Agentd
  bridges: ReturnType<typeof makeFakeBridges>
  link: LegacyPhoneLink
  phone: V1Phone
}

async function setup(
  brain: Brain = clickBrain('e2'),
  extra: Partial<ConstructorParameters<typeof Agentd>[0]> = {},
  now?: () => number,
  linkExtra: Partial<ConstructorParameters<typeof LegacyPhoneLink>[0]> = {},
): Promise<Harness> {
  const pc = await generateDevice(true)
  const bridges = payBridges()
  const agentd = new Agentd({ brain, bridges, level: 'ask', ...extra })
  const link = new LegacyPhoneLink({
    keys: pc,
    agentd,
    secret: SECRET,
    relayUrl: 'https://relay.example.com',
    pcName: 'Dool2 PC',
    ...(now ? { now } : {}),
    ...linkExtra,
    send: (env) => phone.deliver(env),
  })
  const phone = new V1Phone(link, pc.id, pc.boxPub)
  await phone.init()
  return { agentd, bridges, link, phone }
}

/** Pair + register approve-keys, then mint a pending `pay` approval and return its view (as the phone received it). */
async function pairedWithPayApproval(h: Harness): Promise<{ view: ApprovalView; hash: string }> {
  await h.phone.pair()
  await h.phone.registerApproveKeys()
  const res = await h.agentd.send('pay for the order')
  const card = res.approvalsNeeded[0]
  if (!card) throw new Error('expected a pending pay approval')
  await h.link.announceApproval(card)
  const msgs = await h.phone.received()
  const announced = msgs.find((m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval')
  if (!announced) throw new Error('expected an announced approval view')
  return { view: announced.approval, hash: card.hash }
}

describe('v1-compat phone link', () => {
  let h: Harness
  beforeEach(async () => {
    h = await setup()
  })

  it('pairs a v1 phone and registers its RAW Ed25519 device key', async () => {
    expect(h.link.paired()).toBe(false)
    expect(h.agentd.hasDevice()).toBe(false)
    await h.phone.pair()
    expect(h.link.paired()).toBe(true)
    // registerDevice accepted the raw Ed25519 signPub (converted to SPKI PEM), not only a PEM.
    expect(h.agentd.hasDevice()).toBe(true)
    const msgs = await h.phone.received()
    expect(msgs.map((m) => m.kind)).toContain('paired')
    expect(msgs.map((m) => m.kind)).toContain('state')
  })

  it('refuses a second v1 phone once one is paired (it cannot prove the paired key agreed)', async () => {
    await h.phone.pair()
    const second = new V1Phone(h.link, h.link.invite().pc, h.link.invite().k)
    await second.init()
    await second.pair()
    // the link (whose sends all land in the first phone's outbox) never answered the second phone
    expect(h.phone.outbox.some((env) => env.to === second.keys.id)).toBe(false)
    // the first phone is still the one paired; it can re-pair itself
    await h.phone.pair()
    expect(h.link.paired()).toBe(true)
  })

  it('rejects a wrong pairing secret (no device registered)', async () => {
    // The phone echoes a secret that does not match the invite's.
    await h.phone.pair('a-wrong-secret')
    expect(h.link.paired()).toBe(false)
    expect(h.agentd.hasDevice()).toBe(false)
  })

  it('verifies a P-256 pay-key approval over approvalSignText and resumes the gated action', async () => {
    const { view, hash } = await pairedWithPayApproval(h)
    expect(view.kind).toBe('money')
    expect(h.bridges.calls).not.toContain('page.click:e2')

    const sig = h.phone.signP256(view, 'approve', 'pay')
    await h.phone.decide(view, 'approve', sig, 'pay')

    const msgs = await h.phone.received()
    const decided = msgs.filter((m): m is Extract<PcToPhone, { kind: 'decided' }> => m.kind === 'decided')
    expect(decided.at(-1)?.ok).toBe(true)
    expect(h.agentd.isApproved(hash)).toBe(true)

    // The approval resumes the real `pay`: the engine re-runs exactly that action.
    const resumed = await h.agentd.send('pay for the order', { approved: [hash] })
    expect(resumed.approvalsNeeded).toHaveLength(0)
    expect(h.bridges.calls).toContain('page.click:e2')
    expect(resumed.gateDecisions.find((g) => g.tier === 'pay')?.decision).toBe('run')
  })

  it('rejects a tampered P-256 signature (nonce not spent, action not approved)', async () => {
    const { view, hash } = await pairedWithPayApproval(h)
    const good = Buffer.from(h.phone.signP256(view, 'approve', 'pay'), 'base64url')
    good[0] = (good[0] ?? 0) ^ 0xff
    await h.phone.decide(view, 'approve', good.toString('base64url'), 'pay')

    const msgs = await h.phone.received()
    const decided = msgs.filter((m): m is Extract<PcToPhone, { kind: 'decided' }> => m.kind === 'decided')
    expect(decided.at(-1)?.ok).toBe(false)
    expect(h.agentd.isApproved(hash)).toBe(false)

    // The nonce was not spent, so the genuine signature still resumes afterwards.
    await h.phone.decide(view, 'approve', h.phone.signP256(view, 'approve', 'pay'), 'pay')
    expect(h.agentd.isApproved(hash)).toBe(true)
  })

  it('a phone with no chip keys cannot approve a payment with its software pairing key', async () => {
    await h.phone.pair() // no registerApproveKeys -> only the software pairing key
    const res = await h.agentd.send('pay for the order')
    const card = res.approvalsNeeded[0]
    if (!card) throw new Error('expected a pending pay approval')
    await h.link.announceApproval(card)
    const announced = (await h.phone.received()).find(
      (m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval',
    )
    if (!announced) throw new Error('expected an announced approval view')
    await h.phone.decide(
      announced.approval,
      'approve',
      await h.phone.signEd25519(announced.approval, 'approve'),
    )
    expect(h.agentd.isApproved(card.hash)).toBe(false)
  })

  it('verifies the Ed25519 pairing-key fallback for a non-payment approval when no chip keys are registered', async () => {
    const c = await setup(clickBrain('e2'), { classify: () => ({ tier: 'contact' }) })
    await c.phone.pair()
    const res = await c.agentd.send('send the message')
    const card = res.approvalsNeeded[0]
    if (!card) throw new Error('expected a pending contact approval')
    await c.link.announceApproval(card)
    const announced = (await c.phone.received()).find(
      (m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval',
    )
    if (!announced) throw new Error('expected an announced approval view')
    expect(announced.approval.kind).not.toBe('money')
    await c.phone.decide(
      announced.approval,
      'approve',
      await c.phone.signEd25519(announced.approval, 'approve'),
    )
    expect(c.agentd.isApproved(card.hash)).toBe(true)
  })
})

describe('v1 pairing secret is one-time', () => {
  it('is spent by the first pairing; the next invite carries a fresh secret', async () => {
    const h = await setup()
    expect(h.link.invite().s).toBe(SECRET)
    await h.phone.pair()
    expect(h.link.paired()).toBe(true)
    const next = h.link.invite().s
    expect(next).not.toBe(SECRET)
    expect(Buffer.from(next, 'base64url').length).toBe(24)
  })

  it('a reused secret pairs nobody', async () => {
    const h = await setup()
    await h.phone.pair()
    const other = new V1Phone(h.link, h.link.invite().pc, h.link.invite().k)
    await other.init()
    await other.pair(SECRET)
    expect(h.phone.outbox.some((env) => env.to === other.keys.id)).toBe(false)
  })

  it('expires after 10 minutes', async () => {
    let clock = 1_000_000
    const h = await setup(clickBrain('e2'), {}, () => clock)
    clock += 10 * 60_000 + 1
    await h.phone.pair()
    expect(h.link.paired()).toBe(false)
  })

  it('dies after 5 wrong secrets, even if the right one comes next', async () => {
    const h = await setup()
    for (let i = 0; i < 5; i++) await h.phone.pair(`wrong-${i}`)
    await h.phone.pair(SECRET)
    expect(h.link.paired()).toBe(false)
    expect(h.link.invite().s).not.toBe(SECRET)
  })
})

/** A brain that just says one line and ends — the shape the demo brain uses for a plain chat answer. */
function textBrain(text: string): Brain {
  return {
    id: 'pi',
    label: 'text',
    async ready() {
      return true
    },
    async *run() {
      yield { kind: 'text', text }
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

/** A brain that says a line, then blocks on `gate` before ending — lets a test cancel while a turn is in flight. */
/** A brain that streams `text`, calls `entered` once it is inside the turn, then holds the turn open until `gate`. */
function gatedBrain(text: string, gate: Promise<void>, entered: () => void = () => {}): Brain {
  return {
    id: 'pi',
    label: 'gated',
    async ready() {
      return true
    },
    async *run() {
      yield { kind: 'text', text }
      entered()
      await gate
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

/**
 * A brain that records the messages (role + content) it is handed each run, then answers with a fixed line. Lets a
 * test see exactly what history the daemon threaded into the engine turn.
 */
function recordingBrain(answer: string, seen: { role: string; content: string }[][]): Brain {
  return {
    id: 'pi',
    label: 'recording',
    async ready() {
      return true
    },
    async *run(input) {
      seen.push(input.messages.map((m) => ({ role: m.role, content: m.content })))
      yield { kind: 'text', text: answer }
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

/** Every `stream` event the phone received, in order. */
function streams(msgs: PcToPhone[]): DaemonStreamEvent[] {
  return msgs
    .filter((m): m is Extract<PcToPhone, { kind: 'stream' }> => m.kind === 'stream')
    .map((m) => m.event)
}

/** The streamed assistant text (concatenated text deltas). */
function streamedText(msgs: PcToPhone[]): string {
  return streams(msgs)
    .filter((e) => e.type === 'agent' && e.event.type === 'text')
    .map((e) => (e.type === 'agent' && e.event.type === 'text' ? e.event.delta : ''))
    .join('')
}

describe('v1-compat phone chat', () => {
  it('hello is answered with state and health so the app shows connected', async () => {
    const h = await setup(textBrain('Hi.'))
    await h.phone.pair()
    await h.phone.hello()
    const msgs = await h.phone.received()
    expect(msgs.map((m) => m.kind)).toContain('state')
    expect(msgs.map((m) => m.kind)).toContain('health')
  })

  it('a proactive note lands in the conversation as an assistant message (ADR 0075)', async () => {
    const h = await setup(textBrain('Hi.'))
    await h.link.announceNote('nobody paired yet') // no phone: nothing kept
    await h.phone.pair()
    await h.link.announceNote('The parcel arrives today.')
    const msgs = await h.phone.received()
    const saved = streams(msgs).filter((e) => e.type === 'saved')
    expect(saved.map((e) => (e.type === 'saved' ? [e.message.role, e.message.text] : []))).toEqual([
      ['assistant', 'The parcel arrives today.'],
    ])
  })

  it('an ask runs a turn and streams the assistant answer, then a final idle state', async () => {
    const h = await setup(textBrain('Here is your answer.'))
    await h.phone.pair()
    await h.phone.ask('what is up?')
    const msgs = await h.phone.received()

    // The user message was saved (so the app's optimistic bubble resolves).
    const saved = streams(msgs).filter((e) => e.type === 'saved')
    const savedUser = saved.find((e) => e.type === 'saved' && e.message.role === 'user')
    expect(savedUser && savedUser.type === 'saved' ? savedUser.message.text : '').toBe('what is up?')

    // The assistant answer streamed as text and was saved as the final message.
    expect(streamedText(msgs)).toBe('Here is your answer.')
    const savedAssistant = saved.find((e) => e.type === 'saved' && e.message.role === 'assistant')
    expect(savedAssistant && savedAssistant.type === 'saved' ? savedAssistant.message.text : '').toBe(
      'Here is your answer.',
    )
    // The stream closed and the conversation ended idle.
    expect(streams(msgs).some((e) => e.type === 'end')).toBe(true)
    const status = msgs.filter(
      (m): m is Extract<PcToPhone, { kind: 'conversation-status' }> => m.kind === 'conversation-status',
    )
    expect(status.at(-1)?.busy).toBe(false)
  })

  it('a reconnecting app restores the conversation with a conversation request', async () => {
    const h = await setup(textBrain('Done.'))
    await h.phone.pair()
    await h.phone.ask('remember this')
    h.phone.outbox.length = 0 // a fresh reconnect: only look at what the resync fetch returns
    await h.phone.conversation()
    const conv = (await h.phone.received()).find(
      (m): m is Extract<PcToPhone, { kind: 'conversation' }> => m.kind === 'conversation',
    )
    expect(conv).toBeDefined()
    const roles = conv?.state.messages.map((m) => `${m.role}:${m.text}`) ?? []
    expect(roles).toEqual(['user:remember this', 'assistant:Done.'])
    expect(conv?.state.busy).toBe(false)
  })

  it('cancel stops a running turn: busy clears and the answer is dropped', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let entered = (): void => {}
    const inside = new Promise<void>((r) => {
      entered = r
    })
    const h = await setup(gatedBrain('working…', gate, entered))
    await h.phone.pair()

    const running = h.phone.ask('do the thing') // blocks inside the turn on the gate
    // Cancel only once the turn is really running: a cancel that lands before the turn starts has nothing to stop.
    await inside
    await h.phone.cancel()
    release()
    await running

    const msgs = await h.phone.received()
    // Text streams live (ADR 0049), so what came before the cancel may have streamed; nothing after it does, and no
    // assistant answer is saved.
    expect(streamedText(msgs)).not.toContain('working…working…')
    expect(streams(msgs).some((e) => e.type === 'saved' && e.message.role === 'assistant')).toBe(false)
    // The conversation ended idle (busy false) and the stream was closed.
    const status = msgs.filter(
      (m): m is Extract<PcToPhone, { kind: 'conversation-status' }> => m.kind === 'conversation-status',
    )
    expect(status.at(-1)?.busy).toBe(false)
    expect(streams(msgs).some((e) => e.type === 'end')).toBe(true)
    // The stop is the big stop (ADR 0064): the chat says what was stopped, as an app note.
    const notes = streams(msgs).flatMap((e) =>
      e.type === 'saved' && e.message.role === 'user' && e.message.text.includes('멈췄어요')
        ? [e.message.text]
        : [],
    )
    expect(notes[0]).toContain('하던 일')
  })

  it('threads the running conversation into the next turn, so a follow-up has context', async () => {
    const seen: { role: string; content: string }[][] = []
    const h = await setup(recordingBrain('파스타 추천해요.', seen))
    await h.phone.pair()

    // First message: no prior history, just the one user message.
    await h.phone.ask('오늘 저녁 뭐 먹을까?')
    expect(seen[0]).toEqual([{ role: 'user', content: '오늘 저녁 뭐 먹을까?' }])

    // Follow-up on the same connection: the engine turn now carries the earlier user message AND the assistant's
    // saved answer as history, then the new user message last — so "그럼 그거 말고" resolves against real context.
    await h.phone.ask('그럼 그거 말고')
    expect(seen[1]).toEqual([
      { role: 'user', content: '오늘 저녁 뭐 먹을까?' },
      { role: 'assistant', content: '파스타 추천해요.' },
      { role: 'user', content: '그럼 그거 말고' },
    ])
  })

  it('still surfaces a pay approval as a card and resumes it via decide, during chat', async () => {
    const h = await setup() // the pay-clicking brain
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    // The app sends the message through `ask`; the pay action pauses for a signature.
    await h.phone.ask('pay for the order')
    // The card is announced from the turn's event stream (not awaited by ask): wait for it to land.
    const announced = await h.phone.waitFor(
      (m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval',
    )
    const view = announced.approval
    expect(view.kind).toBe('money')

    await h.phone.decide(view, 'approve', h.phone.signP256(view, 'approve', 'pay'), 'pay')
    expect(h.agentd.isApproved(view.id)).toBe(true)
    const resumed = await h.agentd.send('pay for the order', { approved: [view.id] })
    expect(resumed.gateDecisions.find((g) => g.tier === 'pay')?.decision).toBe('run')
  })
})

/** Every `agent`.`tool` work-line step the phone received (name/title/detail), in order. */
function toolSteps(
  msgs: PcToPhone[],
): { name: string; title?: string; detail?: { k: string; v: string }[] }[] {
  return streams(msgs).flatMap((e) =>
    e.type === 'agent' && e.event.type === 'tool'
      ? [
          {
            name: e.event.name,
            ...(e.event.title ? { title: e.event.title } : {}),
            ...(e.event.detail ? { detail: e.event.detail } : {}),
          },
        ]
      : [],
  )
}

/**
 * A brain that shows live work: it reasons (thinking), drives the `code` hand to open a page (whose URL carries a
 * secret token) and read it, then answers. Mirrors how the real brain narrates and acts across a turn.
 */
function progressBrain(answer: string): Brain {
  return {
    id: 'pi',
    label: 'progress',
    async ready() {
      return true
    },
    async *run(input) {
      if (input.messages.some((m) => m.role === 'tool')) {
        yield { kind: 'text', text: answer }
        yield { kind: 'turn_end', stop: 'done' }
        return
      }
      yield { kind: 'thinking', text: '어디서 예약할지 생각 중' }
      yield {
        kind: 'tool_call',
        call: {
          id: 'c1',
          name: 'code',
          args: {
            code: 'await page.goto("https://www.catchtable.co.kr/book?token=SECRET123"); return JSON.stringify(await page.snapshot())',
          },
        },
      }
      yield { kind: 'turn_end', stop: 'tool' }
    },
  }
}

describe('v1-compat phone live progress', () => {
  it('surfaces thinking + a code step + the answer, and a busy→idle transition', async () => {
    const h = await setup(progressBrain('캐치테이블에서 예약했어요.'))
    await h.phone.pair()
    await h.phone.ask('강남 파스타집 예약해줘')
    const msgs = await h.phone.received()
    const steps = toolSteps(msgs)

    // (a) a visible "thinking/working" status line (the app renders it as "생각하는 중").
    expect(steps.some((s) => s.title === '생각하는')).toBe(true)

    // (b) a human Korean step for the `code` hand: opening a page, with only the masked host in the detail.
    const open = steps.find((s) => s.title === '웹페이지 여는')
    expect(open).toBeDefined()
    expect(open?.detail).toEqual([{ k: 'url', v: 'www.catchtable.co.kr' }])

    // (c) the final answer still streams through as text and is saved.
    expect(streamedText(msgs)).toBe('캐치테이블에서 예약했어요.')
    const saved = streams(msgs).find((e) => e.type === 'saved' && e.message.role === 'assistant')
    expect(saved && saved.type === 'saved' ? saved.message.text : '').toBe('캐치테이블에서 예약했어요.')

    // (d) busy while it works, idle once it is done (the app starts and stops its spinner).
    const status = msgs.filter(
      (m): m is Extract<PcToPhone, { kind: 'conversation-status' }> => m.kind === 'conversation-status',
    )
    expect(status[0]?.busy).toBe(true)
    expect(status.at(-1)?.busy).toBe(false)

    // No raw code, tool JSON, or secret-bearing URL ever reaches the wire — only the Korean step and masked host.
    const wire = JSON.stringify(streams(msgs))
    expect(wire).not.toContain('SECRET123')
    expect(wire).not.toContain('page.goto')
    expect(wire).not.toContain('page.snapshot')
    // Every work-line step is sent as the `code` hand with no args (the app labels it from our title, not the input).
    for (const s of steps) expect(s.name).toBe('code')
  })
})

describe('the v2 Ed25519-over-hash approval path is untouched', () => {
  it('verifyApproval still accepts a hash-signature and rejects a tampered one', () => {
    const { privateKeyPem, publicKeyPem } = generateDeviceKeyPair()
    const envelope = envelopeForAction({ tier: 'pay', label: 'Pay 50,000 won', amountKrw: 50_000 })
    const sig = signApproval(envelope, privateKeyPem)
    expect(verifyApproval(envelope, sig, publicKeyPem)).toBe(true)
    const bytes = Buffer.from(sig, 'base64')
    bytes[0] = (bytes[0] ?? 0) ^ 0xff
    expect(verifyApproval(envelope, bytes.toString('base64'), publicKeyPem)).toBe(false)
  })
})

describe('v1-compat remote screen of a handed-over tab (ADR 0056)', () => {
  it('shows a hand-off card, serves frames and input only while handed over, and Done gives the tab back', async () => {
    const calls: { cmd: string; args?: Record<string, unknown> }[] = []
    const handoff = new HandoffController({
      caller: {
        async call(cmd, args) {
          calls.push({ cmd, ...(args ? { args } : {}) })
          return cmd === 'screenshot' ? { data: 'SHOT' } : {}
        },
      },
    })
    const h = await setup(clickBrain('e2'), { handoff })
    await h.phone.pair()
    // Not handed over: no picture, no input
    await h.phone.screen(7)
    await h.phone.remote({ tabId: 7, action: 'tap', x: 0.5, y: 0.5 })
    expect(calls.some((c) => c.cmd === 'remote')).toBe(false)

    const ended = handoff.begin({ tabId: 7, reason: 'Please solve the robot check', why: 'captcha' })
    await h.phone.screen(7)
    await h.phone.remote({ tabId: 7, action: 'tap', x: 0.25, y: 0.75 })
    expect(calls.find((c) => c.cmd === 'remote')?.args).toEqual({ tabId: 7, action: 'tap', x: 0.25, y: 0.75 })
    expect(handoff.owner(7)).toBe('person')
    await h.phone.remote({ tabId: 7, action: 'done' })
    await expect(ended).resolves.toEqual({ outcome: 'done', by: 'phone' })

    const got = await h.phone.received()
    const saved = got.flatMap((m) =>
      m.kind === 'stream' && m.event.type === 'saved' && m.event.message.role === 'tool'
        ? [m.event.message]
        : [],
    )
    expect(JSON.parse(saved[0]?.text ?? '{}')).toEqual({
      kind: 'handoff',
      tabId: 7,
      reason: 'Please solve the robot check',
    })
    const screens = got.flatMap((m) => (m.kind === 'screen' ? [m] : []))
    expect(screens[0]?.error).toBeTruthy()
    expect(screens.some((m) => m.shot === 'SHOT')).toBe(true)
  })
})

describe('phone live status (ADR 0052/0053)', () => {
  /** An Agentd whose turn replays a fixed list of events, so the phone mapping is checked without a model. */
  class ReplayAgentd extends Agentd {
    constructor(private readonly events: AgentdEvent[]) {
      super({ brain: textBrain(''), bridges: makeFakeBridges() })
    }
    override async send(_message: string, opts: SendOptions = {}): Promise<SendResult> {
      for (const e of this.events) opts.onEvent?.(e)
      await new Promise((r) => setTimeout(r, 0))
      return {
        system: '',
        transcript: [],
        gateDecisions: [],
        notices: [],
        approvalsNeeded: [],
        blocked: [],
        stop: 'done',
      }
    }
  }

  it('maps thinking, the contract, checking, continuing, wrapping up and compacting to the work line', async () => {
    const pc = await generateDevice(true)
    const agentd = new ReplayAgentd([
      { type: 'status', phase: 'thinking' },
      { type: 'thinking', text: 'hmm' },
      { type: 'contract', goal: 'g', doneWhen: [], needsPerson: [], risky: false },
      { type: 'status', phase: 'checking' },
      { type: 'finish_check', outcome: 'continue', missing: ['x'], unsourced: [], continues: 1 },
      { type: 'status', phase: 'continuing' },
      { type: 'status', phase: 'compacting' },
      { type: 'status', phase: 'checking' },
      { type: 'finish_check', outcome: 'pass', missing: [], unsourced: [], continues: 1 },
      { type: 'text', text: 'Done.' },
    ])
    let phone: V1Phone | undefined
    const link = new LegacyPhoneLink({
      keys: pc,
      agentd,
      secret: SECRET,
      relayUrl: 'https://relay.example.com',
      send: (env) => phone?.outbox.push(env),
    })
    phone = new V1Phone(link, pc.id, pc.boxPub)
    await phone.init()
    await phone.pair()
    await phone.ask('book it')
    const msgs = await phone.received()
    const steps = streams(msgs).flatMap((e) =>
      e.type === 'agent' && e.event.type === 'tool' && e.event.title ? [e.event.title] : [],
    )
    expect(steps).toEqual([
      '생각하는',
      '할 일을 정리하는',
      '끝내기 전에 한 번 더 확인하는',
      '남은 일이 있어 이어서 하는',
      '긴 대화를 정리하는',
      '끝내기 전에 한 번 더 확인하는',
      '마무리하는',
    ])
    // While the check judges the draft the app keeps it in the progress card; it ends idle and not checking.
    const status = msgs.filter(
      (m): m is Extract<PcToPhone, { kind: 'conversation-status' }> => m.kind === 'conversation-status',
    )
    expect(status.some((s) => s.checking === true)).toBe(true)
    expect(status.at(-1)).toMatchObject({ busy: false })
    expect(status.at(-1)?.checking).toBeUndefined()
  })

  it('a message sent from the phone mid-turn is steered into the running turn, not queued', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const seen: { role: string; content: string }[][] = []
    let round = 0
    const brain: Brain = {
      id: 'pi',
      label: 'slow',
      async ready() {
        return true
      },
      async *run(input) {
        seen.push(input.messages.map((m) => ({ role: m.role, content: m.content })))
        if (round++ === 0) {
          await gate
          yield { kind: 'tool_call', call: { id: 'm1', name: 'memory', args: { op: 'find' } } }
          yield { kind: 'turn_end', stop: 'tool' }
          return
        }
        yield { kind: 'text', text: 'Saturday it is.' }
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const h = await setup(brain)
    await h.phone.pair()
    const running = h.phone.ask('book Friday')
    for (let i = 0; i < 20 && !h.agentd.running; i++) await new Promise((r) => setTimeout(r, 5))
    expect(h.agentd.running).toBe(true)
    await h.phone.ask('make it Saturday')
    release()
    await running

    expect(seen[1]?.some((m) => m.role === 'user' && m.content === 'make it Saturday')).toBe(true)
    const msgs = await h.phone.received()
    const saved = streams(msgs).flatMap((e) =>
      e.type === 'saved' && e.message.role === 'user' ? [e.message.text] : [],
    )
    expect(saved).toEqual(['book Friday', 'make it Saturday'])
    const status = msgs.filter(
      (m): m is Extract<PcToPhone, { kind: 'conversation-status' }> => m.kind === 'conversation-status',
    )
    expect(status.every((s) => s.queued.length === 0)).toBe(true)
    expect(streamedText(msgs)).toContain('Saturday it is.')
  })
})

/** Two v1 phones on one link: the link's sends go to whichever phone they are sealed for. */
async function twoPhones(): Promise<{
  agentd: Agentd
  link: LegacyPhoneLink
  first: V1Phone
  second: V1Phone
}> {
  const pc = await generateDevice(true)
  const agentd = new Agentd({ brain: clickBrain('e2'), bridges: payBridges(), level: 'ask' })
  const phones: V1Phone[] = []
  const link = new LegacyPhoneLink({
    keys: pc,
    agentd,
    secret: SECRET,
    relayUrl: 'https://relay.example.com',
    pcName: 'Dool2 PC',
    send: (env) => phones.find((p) => p.keys.id === env.to)?.deliver(env),
  })
  const first = new V1Phone(link, pc.id, pc.boxPub)
  const second = new V1Phone(link, pc.id, pc.boxPub)
  await first.init()
  await second.init()
  phones.push(first, second)
  return { agentd, link, first, second }
}

const isSigned = (m: PcToPhone): m is Extract<PcToPhone, { kind: 'signed-result' }> =>
  m.kind === 'signed-result'

describe('chip-signed spending cap from the store app (ADR 0079)', () => {
  it('sets the cap with a fresh chip signature and shows it in state', async () => {
    const h = await setup()
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    await h.phone.spendingCap(500_000, 'month')
    const r = await h.phone.waitFor(isSigned)
    expect(r).toMatchObject({ op: 'spending-cap', ok: true })
    expect(h.agentd.spending().cap).toEqual({ amountKrw: 500_000, period: 'month' })
    const states = (await h.phone.received()).filter((m) => m.kind === 'state')
    expect(states.at(-1)).toMatchObject({ spending: { cap: { amountKrw: 500_000, period: 'month' } } })
  })

  it('refuses a signature over another amount, a stale one and a replay', async () => {
    const h = await setup()
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    const at = Date.now()
    // signed for 100,000 but asks for 9,000,000
    await h.phone.spendingCap(
      9_000_000,
      'month',
      at,
      h.phone.signChip(capSignText({ amountKrw: 100_000, period: 'month' }, at)),
    )
    await h.phone.spendingCap(100_000, 'month', at - 10 * 60_000)
    expect(h.agentd.spending().cap).toBeUndefined()
    const sig = h.phone.signChip(capSignText({ amountKrw: 100_000, period: 'month' }, at))
    await h.phone.spendingCap(100_000, 'month', at, sig)
    expect(h.agentd.spending().cap?.amountKrw).toBe(100_000)
    h.agentd.setSpendingCap({ amountKrw: 1_000, period: 'month' })
    await h.phone.spendingCap(100_000, 'month', at, sig)
    expect(h.agentd.spending().cap?.amountKrw).toBe(1_000)
  })

  it('refuses a phone with no chip key', async () => {
    const h = await setup()
    await h.phone.pair()
    await h.phone.spendingCap(100_000, 'day')
    expect((await h.phone.waitFor(isSigned)).ok).toBe(false)
    expect(h.agentd.spending().cap).toBeUndefined()
  })
})

describe("a new store-app phone takes over only with the paired phone's chip signature (ADR 0079)", () => {
  const isRequest = (m: PcToPhone): m is Extract<PcToPhone, { kind: 'device-change-request' }> =>
    m.kind === 'device-change-request'

  it('asks the paired phone, and on its signed go-ahead moves the device key to the new phone', async () => {
    const { agentd, link, first, second } = await twoPhones()
    await first.pair()
    await first.registerApproveKeys()
    const secret = link.invite().s
    await second.pair(secret)
    const req = (await first.waitFor(isRequest)).request
    expect(req.name).toBe('Test iPhone')
    // nothing changed yet: the new phone heard nothing
    expect(second.outbox).toHaveLength(0)
    await first.deviceChange(req, 'approve')
    expect((await first.waitFor(isSigned)).ok).toBe(true)
    await second.waitFor((m): m is Extract<PcToPhone, { kind: 'paired' }> => m.kind === 'paired')
    // the old phone is unpaired: its requests are dropped
    const before = first.outbox.length
    await first.hello()
    expect(first.outbox.length).toBe(before)
    expect(agentd.hasDevice()).toBe(true)
  })

  it('keeps the paired phone on a signed reject, and refuses a go-ahead signed for another key', async () => {
    const { link, first, second } = await twoPhones()
    await first.pair()
    await first.registerApproveKeys()
    await second.pair(link.invite().s)
    const req = (await first.waitFor(isRequest)).request
    // a go-ahead signed over a different new key does not verify
    await first.deviceChange({ ...req, newKeyHash: 'f'.repeat(64) }, 'approve')
    expect((await first.waitFor(isSigned)).ok).toBe(false)
    expect(second.outbox).toHaveLength(0)
    await first.deviceChange(req, 'reject')
    const results = (await first.received()).filter(isSigned)
    expect(results.at(-1)?.ok).toBe(true)
    expect(second.outbox).toHaveLength(0)
    await first.hello()
    expect((await first.received()).filter((m) => m.kind === 'state').length).toBeGreaterThan(1)
  })

  it('refuses a new phone outright when the paired phone has no chip key to decide with', async () => {
    const { link, first, second } = await twoPhones()
    await first.pair()
    await second.pair(link.invite().s)
    expect((await first.received()).some((m) => m.kind === 'device-change-request')).toBe(false)
    expect(second.outbox).toHaveLength(0)
  })
})

describe('cards that ask the person reach the store app (ADR 0063)', () => {
  const isCards = (m: PcToPhone): m is Extract<PcToPhone, { kind: 'ask-cards' }> =>
    m.kind === 'ask-cards' && m.cards.length > 0
  const askBrain = (): Brain =>
    scriptedBrain([
      [
        {
          kind: 'tool_call',
          call: {
            id: 'a1',
            name: 'ask',
            args: {
              reason: 'needs_person',
              questions: [{ text: 'Which month?', options: ['October', 'November'], allowOther: false }],
            },
          },
        },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])

  it('pushes the open card and the phone answer resumes the turn', async () => {
    const h = await setup(askBrain())
    await h.phone.pair()
    const turn = h.agentd.send('how much did I spend?')
    const card = (await h.phone.waitFor(isCards)).cards[0]
    expect(card?.items[0]?.options).toEqual(['October', 'November'])
    await h.phone.cardAnswer({
      id: card?.id ?? '',
      answers: [{ itemId: card?.items[0]?.id ?? '', choice: 'November' }],
    })
    await turn
    expect(h.agentd.asks()).toHaveLength(0)
  })

  it('closes the card on a dismiss', async () => {
    const h = await setup(askBrain())
    await h.phone.pair()
    const turn = h.agentd.send('how much did I spend?')
    const card = (await h.phone.waitFor(isCards)).cards[0]
    await h.phone.cardAnswer({ id: card?.id ?? '', dismiss: true })
    await turn
    expect(h.agentd.asks()).toHaveLength(0)
  })
})

describe('approval cards carry the recipient and its warning (ADR 0060)', () => {
  it('a page-only recipient comes as structured fields, with the warning still leading `what`', async () => {
    const h = await setup()
    await h.phone.pair()
    const res = await h.agentd.send('pay for the order')
    const card = res.approvalsNeeded[0]
    if (!card) throw new Error('expected a card')
    await h.link.announceApproval({
      ...card,
      envelope: { ...card.envelope, recipient: 'Kim', recipientFrom: 'page' },
    } as typeof card)
    const view = (
      await h.phone.waitFor((m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval')
    ).approval
    expect(view.recipient).toBe('Kim')
    expect(view.recipientWarning).toBe('page-only')
    expect(view.summary && view.what.endsWith(view.summary)).toBe(true)
    expect(view.what.length).toBeGreaterThan(view.summary?.length ?? 0)
  })
})

describe('store app notifications are generic wake-ups (ADR 0080)', () => {
  const key = Buffer.alloc(32, 7).toString('base64url')
  const reg = { token: 'fcm-token-'.padEnd(40, 'x'), key }

  async function withPush(brain: Brain = clickBrain('e2')) {
    const sent: { token: string; title: string; body: string; url?: string }[] = []
    let answer: 'sent' | 'gone' = 'sent'
    const h = await setup(brain, {}, undefined, {
      pushSender: async (r, msg) => {
        sent.push({ token: r.token, title: msg.title, body: msg.body, ...(msg.url ? { url: msg.url } : {}) })
        return answer
      },
    })
    return { h, sent, gone: () => (answer = 'gone') }
  }

  it('saves the address, says so in state, and wakes the phone for an approval without its content', async () => {
    const { h, sent } = await withPush()
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    await h.phone.appPush(reg)
    const state = (await h.phone.received()).filter(
      (m): m is Extract<PcToPhone, { kind: 'state' }> => m.kind === 'state',
    )
    expect(state.at(-1)?.appPush).toBe(true)
    const res = await h.agentd.send('pay for the order')
    const card = res.approvalsNeeded[0]
    if (!card) throw new Error('expected a card')
    await h.link.announceApproval(card)
    await h.link.announceApproval(card) // a repeat announce does not buzz twice
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(`#a=${card.hash}`)
    expect(sent[0]?.title).toBe('승인이 필요해요')
    const text = JSON.stringify(sent)
    expect(text).not.toContain('Pay 50,000')
    expect(text).not.toContain('50000')
    expect(text).not.toContain('shop.example.com')
  })

  it('wakes for a finished answer and a proactive note, never with the text', async () => {
    const { h, sent } = await withPush(textBrain('Your parcel is at the door.'))
    await h.phone.pair()
    await h.phone.appPush(reg)
    await h.phone.ask('where is my parcel?')
    await h.link.announceNote('Rain tomorrow, take an umbrella.')
    expect(sent.map((s) => s.title)).toEqual(['두리가 일을 마쳤어요', '두리가 알려 드려요'])
    expect(JSON.stringify(sent)).not.toMatch(/parcel|umbrella/)
  })

  it('refuses a bad address, forgets one FCM no longer knows, and stays quiet once turned off', async () => {
    const { h, sent, gone } = await withPush(textBrain('ok'))
    await h.phone.pair()
    await h.phone.appPush({ token: 'short', key: 'nope' })
    await h.link.announceNote('one')
    expect(sent).toHaveLength(0)
    await h.phone.appPush(reg)
    gone()
    await h.link.announceNote('two')
    await new Promise((r) => setTimeout(r, 0))
    await h.link.announceNote('three')
    expect(sent).toHaveLength(1)
    await h.phone.appPush(reg)
    await h.phone.appPush(null)
    await h.link.announceNote('four')
    expect(sent).toHaveLength(1)
  })
})

describe('side chats and the Dool2 panel reach the store app (ADR 0082)', () => {
  it('side-new answers with the thread, ask with its id stays in it, state lists it, panel answers', async () => {
    const h = await setup(textBrain('side answer'))
    await h.phone.pair()
    await h.phone.raw({ kind: 'side-new' })
    const made = await h.phone.waitFor(
      (m): m is Extract<PcToPhone, { kind: 'thread' }> => m.kind === 'thread',
    )
    const id = made.thread.id
    await h.phone.raw({ kind: 'ask', threadId: id, text: 'side question' })
    const msgs = await h.phone.received()
    const side = msgs.flatMap((m) => (m.kind === 'stream' && m.threadId === id ? [m.event] : []))
    expect(side.some((e) => e.type === 'saved' && e.message.text === 'side answer')).toBe(true)
    // Nothing went to the main chat.
    expect(streams(msgs).some((e) => e.type === 'saved' && e.message.threadId === 'main')).toBe(false)
    await h.phone.hello()
    const state = (await h.phone.received()).filter(
      (m): m is Extract<PcToPhone, { kind: 'state' }> => m.kind === 'state',
    )
    expect(state.at(-1)?.threads.map((t) => [t.id, t.title, t.side])).toEqual([[id, 'side question', true]])
    await h.phone.raw({ kind: 'panel' })
    const panel = await h.phone.waitFor((m): m is Extract<PcToPhone, { kind: 'panel' }> => m.kind === 'panel')
    expect(panel.panel.activity.map((a) => a.title)).toEqual(['side question'])
    await h.phone.raw({ kind: 'side-delete', id })
    await h.phone.raw({ kind: 'thread', id })
    expect((await h.phone.received()).filter((m) => m.kind === 'thread')).toHaveLength(1)
  })
})

describe('a photo attached on the phone reaches the brain with the message (ADR 0084)', () => {
  it('rides on the user turn as an image; a non-picture is dropped', async () => {
    const seen: { content: string; images?: unknown[] }[][] = []
    const brain: Brain = {
      id: 'pi',
      label: 'eyes',
      async ready() {
        return true
      },
      async *run(input) {
        seen.push(
          input.messages
            .filter((m) => m.role === 'user')
            .map((m) => ({ content: m.content, ...(m.images ? { images: m.images } : {}) })),
        )
        yield { kind: 'text', text: 'A cat.' }
        yield { kind: 'turn_end', stop: 'done' }
      },
    }
    const h = await setup(brain)
    await h.phone.pair()
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]).toString('base64')
    await h.phone.raw({ kind: 'ask', text: 'what is this?', image: jpeg })
    expect(seen[0]?.find((m) => m.content === 'what is this?')?.images).toEqual([
      { mediaType: 'image/jpeg', data: jpeg },
    ])
    await h.phone.raw({
      kind: 'ask',
      text: 'and this?',
      image: Buffer.from('hello world, not a picture').toString('base64'),
    })
    expect(seen[1]?.find((m) => m.content === 'and this?')?.images).toBeUndefined()
  })
})

describe('store app settings rows (ADR 0083)', () => {
  const of =
    <K extends PcToPhone['kind']>(kind: K) =>
    (m: PcToPhone): m is Extract<PcToPhone, { kind: K }> =>
      m.kind === kind
  async function paired(linkExtra: Partial<ConstructorParameters<typeof LegacyPhoneLink>[0]> = {}) {
    const h = await setup(textBrain('ok'), {}, undefined, linkExtra)
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    return h
  }

  it('raises the level only with a fresh chip signature, lowers it freely, and full-auto needs a cap', async () => {
    const h = await paired()
    await h.phone.raw({ kind: 'level', level: 'auto' }) // unsigned raise
    expect(h.agentd.level).toBe('ask')
    let at = Date.now()
    await h.phone.raw({ kind: 'level', level: 'auto', at, sig: h.phone.signChip(levelSignText('full', at)) })
    expect(h.agentd.level).toBe('ask') // signed for another level
    at = Date.now()
    const sig = h.phone.signChip(levelSignText('auto', at))
    await h.phone.raw({ kind: 'level', level: 'auto', at, sig, key: 'pay' })
    expect(h.agentd.level).toBe('auto')
    await h.phone.raw({ kind: 'level', level: 'ask' }) // lowering needs nothing
    expect(h.agentd.level).toBe('ask')
    await h.phone.raw({ kind: 'level', level: 'auto', at, sig, key: 'pay' }) // a replay
    expect(h.agentd.level).toBe('ask')
    at = Date.now()
    await h.phone.raw({ kind: 'level', level: 'full', at, sig: h.phone.signChip(levelSignText('full', at)) })
    expect(h.agentd.level).toBe('ask') // no cap yet
    h.agentd.setSpendingCap({ amountKrw: 100_000, period: 'month' })
    at = Date.now() + 1
    await h.phone.raw({ kind: 'level', level: 'full', at, sig: h.phone.signChip(levelSignText('full', at)) })
    expect(h.agentd.level).toBe('full')
    const states = (await h.phone.received()).filter(of('state'))
    expect(states.at(-1)?.level).toBe('full')
  })

  it("maps the older app's auto-approve switch to the auto level, chip-signed", async () => {
    const h = await paired()
    const at = Date.now()
    await h.phone.raw({
      kind: 'auto-approve',
      on: true,
      at,
      sig: h.phone.signChip(autoApproveSignText(true, at)),
    })
    expect(h.agentd.level).toBe('auto')
    await h.phone.raw({ kind: 'auto-approve', on: false, at: 0, sig: '' })
    expect(h.agentd.level).toBe('ask')
  })

  it('a phone with no chip key cannot raise the level', async () => {
    const h = await setup(textBrain('ok'))
    await h.phone.pair()
    const at = Date.now()
    await h.phone.raw({ kind: 'level', level: 'auto', at, sig: 'x' })
    expect(h.agentd.level).toBe('ask')
    expect((await h.phone.waitFor(isSigned)).ok).toBe(false)
  })

  it('keeps payment methods only with a signature over that exact list, and never a card number', async () => {
    const h = await paired()
    const methods = [
      { kind: 'naverpay' as const },
      { kind: 'card' as const, issuer: '신한카드', last4: '1234' },
    ]
    let at = Date.now()
    await h.phone.raw({
      kind: 'pay-methods-set',
      methods,
      at,
      sig: h.phone.signChip(payMethodsSignText([methods[0]], at)),
    })
    let profile = await h.phone.waitFor(of('profile'))
    expect(profile.payMethods).toEqual([])
    at = Date.now() + 1
    await h.phone.raw({
      kind: 'pay-methods-set',
      methods,
      at,
      sig: h.phone.signChip(payMethodsSignText(methods, at)),
    })
    await new Promise((r) => setTimeout(r, 0))
    profile = (await h.phone.received()).filter(of('profile')).at(-1) as typeof profile
    expect(profile.payMethods?.map((m) => m.kind)).toEqual(['naverpay', 'card'])
    const bad = [{ kind: 'card' as const, issuer: '4111 1111 1111 1111' }]
    at = Date.now() + 2
    await h.phone.raw({
      kind: 'pay-methods-set',
      methods: bad,
      at,
      sig: h.phone.signChip(payMethodsSignText(bad, at)),
    })
    await new Promise((r) => setTimeout(r, 0))
    profile = (await h.phone.received()).filter(of('profile')).at(-1) as typeof profile
    expect(profile.payMethods).toHaveLength(2)
  })

  it('starts over with a chip signature: the chat and memory go, the pairing stays', async () => {
    const h = await paired()
    await h.phone.ask('hello')
    expect(h.agentd.remember({ kind: 'pref', what: 'Seat', value: 'Window seat' }).ok).toBe(true)
    expect(h.agentd.memory()).toHaveLength(1)
    await h.phone.raw({ kind: 'reset', at: Date.now(), services: false, sig: 'forged' })
    expect(h.agentd.memory()).toHaveLength(1)
    const at = Date.now()
    await h.phone.raw({ kind: 'reset', at, services: true, sig: h.phone.signChip(resetSignText(at, true)) })
    expect(h.agentd.memory()).toHaveLength(0)
    const done = (await h.phone.received()).filter(of('reset-done'))
    expect(done.map((d) => d.ok)).toEqual([false, true])
    const conv = (await h.phone.received()).filter(of('conversation')).at(-1)
    expect(conv?.state.messages).toEqual([])
    expect(h.link.paired()).toBe(true)
  })

  it('renames the PC for every phone and keeps a problem report on the PC without secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'reports-'))
    const h = await paired({ reportDir: dir, appVersion: '0.9.0' })
    await h.phone.raw({ kind: 'rename-pc', name: '  Living\u0000 room  PC  ' })
    const state = (await h.phone.received()).filter(of('state')).at(-1)
    expect(state?.pcName).toBe('Living room PC')
    await h.phone.raw({
      kind: 'report',
      note: 'The approval did not open',
      trail: [{ at: 1, what: 'open approval' }],
      app: '0.3.0',
    })
    const r = await h.phone.waitFor(of('reported'))
    expect(r.ok).toBe(true)
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const saved = JSON.parse(readFileSync(join(dir, files[0] as string), 'utf8'))
    expect(saved).toMatchObject({ note: 'The approval did not open', app: '0.3.0', pc: { version: '0.9.0' } })
    expect(saved.trail).toEqual([{ at: 1, what: 'open approval' }])
  })
})

describe('the fields-only view over the store-app link (ADR 0084)', () => {
  it('answers a form request for a tab that is not handed over with an error, never a form', async () => {
    const h = await setup(textBrain('ok'))
    await h.phone.pair()
    await h.phone.raw({ kind: 'form', tabId: 3 })
    await h.phone.raw({ kind: 'form-fill', tabId: 3, values: [{ id: 'e1', value: 'secret' }], press: 'e2' })
    const forms = (await h.phone.received()).filter(
      (m): m is Extract<PcToPhone, { kind: 'form' }> => m.kind === 'form',
    )
    expect(forms).toHaveLength(2)
    for (const f of forms) {
      expect(f.form).toBeUndefined()
      expect(f.error).toBeTruthy()
    }
  })
})

describe('one-tap sign-in hands the provider screen to the person (ADR 0084)', () => {
  it('opens the sign-in page, presses the provider button, hands it over, and connects only once signed in', async () => {
    let signedIn = false
    const calls: string[] = []
    const caller = {
      async call(cmd: string, args?: Record<string, unknown>) {
        calls.push(
          `${cmd}${args?.ref ? ` ${String(args.ref)}` : ''}${args?.url ? ` ${String(args.url)}` : ''}`,
        )
        if (cmd === 'open') return { tabId: 9 }
        if (cmd === 'snapshot')
          return {
            text: signedIn
              ? 'Hello [e1 button "Log out"]'
              : '[e1 button "Sign in"] [e2 button "Continue with Kakao"]',
          }
        return {}
      },
    }
    const card = {
      id: 'shop',
      name: 'Shop',
      site: 'shop.example.com',
      social: ['kakao'],
      loginUrl: 'https://shop.example.com/login',
    } as unknown as ConnectCard
    const h = await setup(textBrain('ok'), {}, undefined, { connections: () => [{ card }] })
    h.agentd.handoff.setCaller(caller)
    await h.phone.pair()
    await h.phone.raw({ kind: 'connect-social', id: 'shop', provider: 'kakao' })
    const opened = await h.phone.waitFor(
      (m): m is Extract<PcToPhone, { kind: 'connect-opened' }> => m.kind === 'connect-opened',
    )
    expect(opened.tabId).toBe(9)
    expect(calls).toEqual(['open https://shop.example.com/login', 'snapshot', 'click e2'])
    expect(h.agentd.handoff.get(9)?.why).toBe('identity')
    // Done before signing in: not connected.
    await h.phone.raw({ kind: 'connect', id: 'shop', action: 'verify' })
    const first = await h.phone.waitFor(
      (m): m is Extract<PcToPhone, { kind: 'connect-result' }> => m.kind === 'connect-result',
    )
    expect(first.ok).toBe(false)
    // Again, signed in this time.
    await h.phone.raw({ kind: 'connect-social', id: 'shop', provider: 'kakao' })
    signedIn = true
    await h.phone.raw({ kind: 'connect', id: 'shop', action: 'verify' })
    const ok = await h.phone.waitFor(
      (m): m is Extract<PcToPhone, { kind: 'connect-result' }> => m.kind === 'connect-result' && m.ok,
    )
    expect(ok.id).toBe('shop')
    // A provider the card does not offer is refused without opening anything.
    calls.length = 0
    await h.phone.raw({ kind: 'connect-social', id: 'shop', provider: 'naver' })
    expect(calls).toEqual([])
  })
})

describe('approval cards on the store app read like the action', () => {
  it('shows the action label, never the gate code, and a formatted amount', async () => {
    const h = await setup()
    await h.phone.pair()
    await h.phone.registerApproveKeys()
    const res = await h.agentd.send('pay for the order')
    const card = res.approvalsNeeded[0]
    if (!card) throw new Error('expected a card')
    await h.link.announceApproval({ ...card, reason: 'ask:pay', amountKrw: 29_900 })
    const view = (await h.phone.received()).find(
      (m): m is Extract<PcToPhone, { kind: 'approval' }> => m.kind === 'approval',
    )?.approval
    expect(view?.what).toBe(card.label)
    expect(view?.what).not.toContain('ask:')
    expect(view?.amount).toBe('29,900원')
  })
})
