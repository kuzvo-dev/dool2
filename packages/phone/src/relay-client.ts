// RelayPhoneClient: the phone-side client that reaches a RUNNING daemon THROUGH A RELAY, so a real phone on another
// network can pair and sign approvals without ever reaching the daemon's loopback HTTP. It is the relay twin of
// DaemonHttpClient (http-client.ts): it satisfies the same two seams the rest of the package drives —
//
//   - DeviceRegistrar (pairing.ts):  registerDevice(publicKeyPem) -> a code-gated `pair` RPC over the relay. Only the
//                                    PUBLIC key crosses the wire; the daemon checks the short pairing code and, on
//                                    success, returns a SCOPED token (pending+approve only), kept privately here. The
//                                    phone never holds the daemon's loopback admin token.
//   - ApprovalTransport (sign.ts):   approve(hash, signature) -> an `approve` RPC carrying the scoped token. So
//                                    `respond`/`approveCard`/`PhoneSimulator` work over the relay unchanged.
//
// Every message is end-to-end encrypted (@dool2/protocol e2e) inside a relay envelope; the relay moves ciphertext
// only. This client holds the phone's RELAY keypair (for the link) and the scoped token (opaque to it), never a
// device signing key and never a secret — the approval signature is made by the keystore seam elsewhere and only
// passed through here.

import type { ActionEnvelope } from '@dool2/approvals'
import type { AskAnswer, AskCard } from '@dool2/core'
import { type DeviceKeys, type Envelope, generateDevice, linkKey, open, seal } from '@dool2/protocol/e2e'
import { LinkClient, type LinkOptions } from '@dool2/protocol/link'
import {
  type Capability,
  HANDOFF_FRAME_KIND,
  type HandoffFrameMsg,
  type HandoffInputReq,
  NOTE_KIND,
  type NoteMsg,
  type PairingOffer,
  type PairRpcHandoff,
  type PairRpcRequest,
  type PairRpcResponse,
  type PairRpcStopped,
  RELAY_RPC_KIND,
} from '@dool2/protocol/pair-rpc'
import type { ApprovalNeeded } from './approval-card.js'
import type { DeviceRegistrar } from './pairing.js'
import type { ApprovalTransport, RespondResult } from './sign.js'

type LinkKey = Awaited<ReturnType<typeof linkKey>>

export interface RelayPhoneClientOptions {
  /** The pairing offer scanned from the desktop QR (or read from the app URL): relay + room + boxPub + code. */
  offer: PairingOffer
  /** The phone's relay identity keypair. A fresh non-extractable one is minted when omitted. */
  keys?: DeviceKeys
  /** A stable device id sent at pairing, so a re-pair replaces the same device. Random if omitted. */
  deviceId?: string
  /** A human device name for the daemon's device list. Optional. */
  label?: string
  /** WebSocket implementation (Node passes `ws`; the browser uses the global). */
  WebSocketImpl?: LinkOptions['WebSocketImpl']
  /** How long to wait for a reply to one RPC before giving up. Default 10 s. */
  requestTimeoutMs?: number
}

interface Waiter {
  resolve: (res: PairRpcResponse) => void
  timer: ReturnType<typeof setTimeout>
}

/** A phone client over the relay. Implements DeviceRegistrar + ApprovalTransport, so it drops into pairDevice,
 *  respond, approveCard and PhoneSimulator just like DaemonHttpClient does for loopback. */
export class RelayPhoneClient implements DeviceRegistrar, ApprovalTransport {
  readonly #offer: PairingOffer
  readonly #deviceId: string
  readonly #label: string | undefined
  readonly #timeout: number
  readonly #waiters = new Map<string, Waiter>()
  #keys: DeviceKeys | undefined
  #presetKeys: DeviceKeys | undefined
  #link: LinkClient | undefined
  readonly #WebSocketImpl: LinkOptions['WebSocketImpl'] | undefined
  #key: LinkKey | undefined
  #ready: Promise<void> | undefined
  #rid = 0
  #seq = 0
  /** The scoped token the daemon issued at pairing. Opaque to the phone; carried on every later request. */
  #token: string | undefined
  #scope: Capability[] = []
  /** tabId -> the viewer of that handed-over tab's live frames (one per tab). */
  readonly #frameListeners = new Map<number, (frame: HandoffFrameMsg) => void>()
  /** Who hears proactive notes the PC pushes (a routine's or the proactive check's result, ADR 0075). */
  readonly #noteListeners = new Set<(note: NoteMsg) => void>()

  constructor(opts: RelayPhoneClientOptions) {
    this.#offer = opts.offer
    this.#presetKeys = opts.keys
    this.#deviceId = opts.deviceId ?? cryptoRandomId()
    this.#label = opts.label
    this.#WebSocketImpl = opts.WebSocketImpl
    this.#timeout = opts.requestTimeoutMs ?? 10_000
  }

  /** The device id this client pairs under. */
  get deviceId(): string {
    return this.#deviceId
  }

  /** The scoped token issued at pairing (undefined before pairing). The phone treats it as opaque. */
  get token(): string | undefined {
    return this.#token
  }

  /** The capabilities the scoped token carries (as the daemon reported them). */
  get scope(): readonly Capability[] {
    return this.#scope
  }

  /** Open the relay connection and derive the shared end-to-end key. Idempotent. */
  async connect(): Promise<void> {
    this.#ready ??= this.#open()
    return this.#ready
  }

  async #open(): Promise<void> {
    const keys = this.#presetKeys ?? (await generateDevice(false))
    this.#keys = keys
    this.#key = await linkKey(keys.boxPriv, this.#offer.boxPub, [keys.id, this.#offer.room])
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('relay-connect-timeout')), this.#timeout)
      const link = new LinkClient({
        relay: this.#offer.relay,
        role: 'phone',
        keys,
        room: this.#offer.room,
        onEnvelope: (env) => void this.#onEnvelope(env),
        onState: (state) => {
          if (state === 'ready') {
            clearTimeout(timer)
            resolve()
          }
        },
        ...(this.#WebSocketImpl ? { WebSocketImpl: this.#WebSocketImpl } : {}),
      })
      this.#link = link
      link.start()
    })
  }

  async #onEnvelope(env: Envelope): Promise<void> {
    if (env.kind === NOTE_KIND && this.#key) {
      let msg: NoteMsg
      try {
        msg = await open<NoteMsg>(this.#key, env)
      } catch {
        return
      }
      if (msg?.t === 'note' && typeof msg.text === 'string') for (const l of this.#noteListeners) l(msg)
      return
    }
    if (env.kind === HANDOFF_FRAME_KIND && this.#key) {
      let msg: HandoffFrameMsg
      try {
        msg = await open<HandoffFrameMsg>(this.#key, env)
      } catch {
        return
      }
      if (msg?.t === 'handoff-frame') this.#frameListeners.get(msg.tabId)?.(msg)
      return
    }
    if (env.kind !== RELAY_RPC_KIND || !this.#key) return
    let res: PairRpcResponse
    try {
      res = await open<PairRpcResponse>(this.#key, env)
    } catch {
      return
    }
    const waiter = this.#waiters.get(res.rid)
    if (!waiter) return
    clearTimeout(waiter.timer)
    this.#waiters.delete(res.rid)
    waiter.resolve(res)
  }

  async #rpc(make: (rid: string) => PairRpcRequest): Promise<PairRpcResponse> {
    await this.connect()
    if (!this.#keys || !this.#key || !this.#link) throw new Error('relay not connected')
    const rid = `r${++this.#rid}`
    const req = make(rid)
    const env = await seal(
      this.#key,
      {
        v: 1,
        from: this.#keys.id,
        to: this.#offer.room,
        kind: RELAY_RPC_KIND,
        seq: ++this.#seq,
        pub: this.#keys.boxPub,
      },
      req,
    )
    const reply = new Promise<PairRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(rid)
        reject(new Error('relay-timeout'))
      }, this.#timeout)
      this.#waiters.set(rid, { resolve, timer })
    })
    this.#link.send(env)
    return reply
  }

  /**
   * DeviceRegistrar seam: run the code-gated `pair` RPC. Sends the pairing code (from the offer) + the device PUBLIC
   * key; on success stores the scoped token the daemon issues. Throws on failure so pairDevice reports the reason.
   */
  async registerDevice(publicKeyPem: string): Promise<void> {
    const res = await this.#rpc((rid) => ({
      rid,
      t: 'pair',
      code: this.#offer.code,
      deviceId: this.#deviceId,
      publicKeyPem,
      ...(this.#label !== undefined ? { label: this.#label } : {}),
    }))
    if (res.t !== 'paired' || !res.ok) {
      throw new Error(`pair failed: ${res.t === 'paired' ? res.reason : res.t}`)
    }
    this.#token = res.token
    this.#scope = res.scope
  }

  /** GET-like: the approval cards awaiting a signature, over the relay (needs the scoped token). */
  async pending(): Promise<ApprovalNeeded[]> {
    if (!this.#token) throw new Error('not paired')
    const res = await this.#rpc((rid) => ({ rid, t: 'pending', token: this.#token as string }))
    if (res.t !== 'pending' || !res.ok)
      throw new Error(`pending failed: ${res.t === 'pending' ? res.reason : res.t}`)
    return res.cards.map((c) => ({
      hash: c.hash,
      envelope: c.envelope as ActionEnvelope,
      ...(c.expiresAt !== undefined ? { expiresAt: c.expiresAt } : {}),
    }))
  }

  /** ApprovalTransport seam: send a signature back for one card (needs the scoped token). */
  async approve(hash: string, signature: string): Promise<RespondResult> {
    if (!this.#token) return { ok: false, reason: 'not-paired' }
    const res = await this.#rpc((rid) => ({
      rid,
      t: 'approve',
      token: this.#token as string,
      hash,
      signature,
    }))
    if (res.t !== 'approve') return { ok: false, reason: 'bad-response' }
    return { ok: res.ok, ...(res.reason !== undefined ? { reason: res.reason } : {}) }
  }

  /** Hear the notes the PC pushes (a routine's or the proactive check's result). Returns a function that stops. */
  onNote(listener: (note: NoteMsg) => void): () => void {
    this.#noteListeners.add(listener)
    return () => this.#noteListeners.delete(listener)
  }

  /** The cards waiting for the person's answer (ADR 0063): questions, scope permissions, drafts to confirm. */
  async asks(): Promise<AskCard[]> {
    if (!this.#token) throw new Error('not paired')
    const res = await this.#rpc((rid) => ({ rid, t: 'asks', token: this.#token as string }))
    if (res.t !== 'asks' || !res.ok) throw new Error(`asks failed: ${res.t === 'asks' ? res.reason : res.t}`)
    return res.cards as AskCard[]
  }

  /** Answer a card (or dismiss it); the turn waiting on the PC goes on. */
  async answer(id: string, answers: AskAnswer[] | 'dismiss'): Promise<RespondResult> {
    if (!this.#token) return { ok: false, reason: 'not-paired' }
    const res = await this.#rpc((rid) => ({
      rid,
      t: 'answer',
      token: this.#token as string,
      id,
      ...(answers === 'dismiss' ? { dismiss: true } : { answers }),
    }))
    if (res.t !== 'answer') return { ok: false, reason: 'bad-response' }
    return { ok: res.ok, ...(res.reason !== undefined ? { reason: res.reason } : {}) }
  }

  /**
   * Attempt an admin operation with the scoped token. The relay bridge always refuses it (no relay token carries the
   * `admin` capability), so this returns `{ ok: false, reason: 'forbidden' }`. Exposed so the capability boundary is
   * exercised directly; the phone app never calls it.
   */
  async callAdmin(op: string): Promise<RespondResult> {
    if (!this.#token) return { ok: false, reason: 'not-paired' }
    const res = await this.#rpc((rid) => ({ rid, t: 'admin', token: this.#token as string, op }))
    if (res.t !== 'admin') return { ok: false, reason: 'bad-response' }
    return { ok: res.ok, reason: res.reason }
  }

  /** The tabs Dool2 handed to the person now (ADR 0056): the phone shows each as a "do this yourself" card. */
  async handoffs(): Promise<PairRpcHandoff[]> {
    if (!this.#token) throw new Error('not paired')
    const res = await this.#rpc((rid) => ({ rid, t: 'handoffs', token: this.#token as string }))
    if (res.t !== 'handoffs' || !res.ok)
      throw new Error(`handoffs failed: ${res.t === 'handoffs' ? res.reason : res.t}`)
    return res.handoffs
  }

  /**
   * Watch a handed-over tab live: frames (base64 JPEG) go to `onFrame`, and `{ end: true }` when the hand-off is over.
   * Returns a stop function. Throws when the tab is not handed over.
   */
  async watchHandoff(tabId: number, onFrame: (frame: HandoffFrameMsg) => void): Promise<() => Promise<void>> {
    if (!this.#token) throw new Error('not paired')
    this.#frameListeners.set(tabId, onFrame)
    const res = await this.#rpc((rid) => ({
      rid,
      t: 'handoff-watch',
      token: this.#token as string,
      tabId,
      on: true,
    }))
    if (res.t !== 'handoff-watch' || !res.ok) {
      this.#frameListeners.delete(tabId)
      throw new Error(`watch failed: ${res.t === 'handoff-watch' ? res.reason : res.t}`)
    }
    return async () => {
      if (this.#frameListeners.get(tabId) === onFrame) this.#frameListeners.delete(tabId)
      await this.#rpc((rid) => ({
        rid,
        t: 'handoff-watch',
        token: this.#token as string,
        tabId,
        on: false,
      })).catch(() => undefined)
    }
  }

  /** The person's tap / text / key / scroll on a handed-over tab. */
  async handoffInput(tabId: number, input: HandoffInputReq['input']): Promise<RespondResult> {
    if (!this.#token) return { ok: false, reason: 'not-paired' }
    const res = await this.#rpc((rid) => ({
      rid,
      t: 'handoff-input',
      token: this.#token as string,
      tabId,
      input,
    }))
    if (res.t !== 'handoff-input') return { ok: false, reason: 'bad-response' }
    return { ok: res.ok, ...(res.reason !== undefined ? { reason: res.reason } : {}) }
  }

  /** The person pressed Done: the tab goes back to Dool2 and its turn continues. */
  async handoffDone(tabId: number): Promise<RespondResult> {
    if (!this.#token) return { ok: false, reason: 'not-paired' }
    const res = await this.#rpc((rid) => ({ rid, t: 'handoff-done', token: this.#token as string, tabId }))
    if (res.t !== 'handoff-done') return { ok: false, reason: 'bad-response' }
    return { ok: res.ok, ...(res.reason !== undefined ? { reason: res.reason } : {}) }
  }

  /** The big stop (ADR 0064): stop everything Dool2 is doing now; resolves to what was stopped. */
  async stop(): Promise<PairRpcStopped> {
    if (!this.#token) throw new Error('not paired')
    const res = await this.#rpc((rid) => ({ rid, t: 'stop', token: this.#token as string }))
    if (res.t !== 'stop' || !res.ok) throw new Error(`stop failed: ${res.t === 'stop' ? res.reason : res.t}`)
    return res.stopped
  }

  /** Close the relay connection. */
  close(): void {
    this.#frameListeners.clear()
    this.#link?.stop()
    for (const w of this.#waiters.values()) clearTimeout(w.timer)
    this.#waiters.clear()
  }
}

/** A random-ish device id without pulling node:crypto (works in the browser bundle too). */
function cryptoRandomId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } }
  if (g.crypto?.randomUUID) return g.crypto.randomUUID()
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
