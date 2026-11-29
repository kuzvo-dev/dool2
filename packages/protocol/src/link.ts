// Relay server connector. Shared by the PC (Node's built-in WebSocket) and the phone (browser).
// When the connection drops it reconnects with a growing delay (up to 30 seconds).
import { type DeviceKeys, type Envelope, signText } from './e2e.js'

/** The official Dool2 relay server (Cloudflare Workers + Durable Objects, apps/relay/src/worker.ts). It cannot read the content */
export const OFFICIAL_RELAY = 'https://relay.dool2.com'

/** The phone app's own link for pairing (dool2://pair#p=…): the Android app opens it (AndroidManifest intent filter) */
export const APP_PAIR_LINK = 'dool2://pair'

export interface LinkOptions {
  /** Relay server address (http(s)://…) */
  relay: string
  role: 'pc' | 'phone'
  keys: DeviceKeys
  /** Phone: the PC id to connect to */
  room?: string
  onEnvelope(env: Envelope): void
  onState?(state: 'connecting' | 'ready' | 'closed'): void
  /** For tests */
  WebSocketImpl?: typeof WebSocket
}

export function helloText(h: { role: string; id: string; room?: string; ts: number }) {
  return `dool2-relay/v1/${h.role}/${h.id}/${h.room ?? ''}/${h.ts}`
}

/** Connection URL. The room (PC id) goes in the URL so the official server can route the connection straight to that room */
export function linkUrl(relay: string, room?: string): string {
  const u = new URL('/link', relay)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  if (room) u.searchParams.set('room', room)
  return u.href
}

export class LinkClient {
  private ws?: WebSocket
  private stopped = false
  private delay = 1_000
  private timer?: ReturnType<typeof setTimeout>
  private outbox: string[] = []
  ready = false

  constructor(private readonly opts: LinkOptions) {}

  start() {
    this.stopped = false
    this.open()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.ws?.close()
    this.ready = false
  }

  /** Queued while there is no connection, and sent once it connects */
  send(env: Envelope) {
    const data = JSON.stringify(env)
    if (this.ready && this.ws?.readyState === 1) this.ws.send(data)
    else this.outbox.push(data)
  }

  private open() {
    const WS = this.opts.WebSocketImpl ?? globalThis.WebSocket
    this.opts.onState?.('connecting')
    const ws = new WS(linkUrl(this.opts.relay, this.opts.role === 'pc' ? this.opts.keys.id : this.opts.room))
    this.ws = ws
    ws.onopen = async () => {
      const { role, keys, room } = this.opts
      const ts = Date.now()
      const sig = await signText(
        keys.signPriv,
        helloText({ role, id: keys.id, ...(room ? { room } : {}), ts }),
      )
      ws.send(
        JSON.stringify({ role, id: keys.id, signPub: keys.signPub, ...(room ? { room } : {}), ts, sig }),
      )
    }
    ws.onmessage = (ev) => {
      let msg: unknown
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if ((msg as { relay?: string }).relay === 'ready') {
        this.ready = true
        this.delay = 1_000
        this.opts.onState?.('ready')
        for (const d of this.outbox.splice(0)) ws.send(d)
        return
      }
      this.opts.onEnvelope(msg as Envelope)
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ready = false
      this.opts.onState?.('closed')
      if (this.stopped) return
      this.timer = setTimeout(() => this.open(), this.delay)
      this.delay = Math.min(this.delay * 2, 30_000)
    }
    ws.onerror = () => {}
  }
}

/** What the phone signs when approving. The PC builds the same text and verifies the signature */
export function approvalSignText(
  a: { id: string; label: string; url: string; what: string; amount?: string; expiresAt: string },
  decision: 'approve' | 'reject',
  /** The chosen payment method, etc. (only included in the signature when present: an approval without a choice is the same text as with older phones) */
  choice?: string,
): string {
  const o: Record<string, unknown> = {
    t: 'dool2-approval/v1',
    id: a.id,
    decision,
    label: a.label,
    url: a.url,
    what: a.what,
    amount: a.amount ?? '',
    expiresAt: a.expiresAt,
    ...(choice ? { choice } : {}),
  }
  return JSON.stringify(
    Object.keys(o)
      .sort()
      .map((k) => [k, o[k]]),
  )
}

/**
 * What the phone signs (with its pairing key) to register its security-chip approval keys (ADR 0043).
 * pay: the key that signs only after a fingerprint, face or PIN; absent on a phone with no screen lock
 */
export function approveKeysSignText(keys: { plain: string; pay?: string }, at: number): string {
  return JSON.stringify([
    ['at', at],
    ['pay', keys.pay ?? ''],
    ['plain', keys.plain],
    ['t', 'dool2-approve-keys/v1'],
  ])
}

/**
 * What the phone signs to turn "check the phone lock for payment approvals" on or off (ADR 0043).
 * Turning it off must be signed with the pay key, so it takes a fingerprint, face or PIN too
 */
export function payConfirmSignText(on: boolean, at: number): string {
  return JSON.stringify([
    ['at', at],
    ['on', on],
    ['t', 'dool2-pay-confirm/v1'],
  ])
}

/** What the phone signs to turn auto-approve on or off (ADR 0030). `at` keeps an old signature from being replayed */
export function autoApproveSignText(on: boolean, at: number): string {
  return JSON.stringify([
    ['at', at],
    ['on', on],
    ['t', 'dool2-auto-approve/v1'],
  ])
}

/** What the phone signs for "start over" (only accepted within 2 minutes) */
export function resetSignText(at: number, services: boolean): string {
  return JSON.stringify([
    ['at', at],
    ['services', services],
    ['t', 'dool2-reset/v1'],
  ])
}

/**
 * What the phone signs, with its secure-chip key (the `pay` key when it has one, else `plain`), to change or read a
 * vault item from the phone (ADR 0011/0026/0043): the exact operation, item and new values, so a signature fits only
 * that one request. `at` is the signing time; the PC accepts it only within 2 minutes and only once.
 */
export function vaultOpSignText(
  op: 'set' | 'delete' | 'reveal',
  id: string,
  at: number,
  values: { username?: string; password?: string } = {},
): string {
  return JSON.stringify([
    ['at', at],
    ['id', id],
    ['op', op],
    ['password', values.password ?? ''],
    ['t', 'dool2-vault-op/v1'],
    ['username', values.username ?? ''],
  ])
}

/**
 * What the paired phone signs, with its secure-chip key (the `pay` key when it has one, else `plain`), to set the
 * full-auto spending cap (ADR 0047, 0079): the exact amount and period, so a signature fits only that one cap. `at` is
 * the signing time; the PC accepts it only within 2 minutes and only once.
 */
export function capSignText(cap: { amountKrw: number; period: 'day' | 'month' }, at: number): string {
  return JSON.stringify([
    ['amountKrw', cap.amountKrw],
    ['at', at],
    ['period', cap.period],
    ['t', 'dool2-spending-cap/v1'],
  ])
}

/**
 * What the paired phone signs, with its secure-chip key, to let a new phone take over (ADR 0043, 0079): the request
 * id and the hash of the exact new pairing key, so the signature fits only that one phone. `approve` hands the
 * payment key over; `reject` drops the request. `at` is the signing time (2 minutes, once).
 */
export function deviceChangeSignText(
  id: string,
  newKeyHash: string,
  decision: 'approve' | 'reject',
  at: number,
): string {
  return JSON.stringify([
    ['at', at],
    ['decision', decision],
    ['id', id],
    ['newKeyHash', newKeyHash],
    ['t', 'dool2-device-change/v1'],
  ])
}

/**
 * What the paired phone signs, with its secure-chip key (the `pay` key when it has one), to RAISE the autonomy level
 * from the store app (ADR 0047, 0083): the exact level, so a signature fits only that change. Lowering needs no
 * signature (it only takes power away). `at` is the signing time; the PC accepts it only within 2 minutes and once.
 */
export function levelSignText(level: 'ask' | 'auto' | 'full', at: number): string {
  return JSON.stringify([
    ['at', at],
    ['level', level],
    ['t', 'dool2-level/v1'],
  ])
}

/**
 * What the paired phone signs, with its secure-chip key, to replace its list of payment methods (ADR 0023, 0083). The
 * list goes in as the exact JSON the phone sends, so a signature fits only that list. The methods hold no secret
 * (names, a card company, at most the last 4 digits), but which one Dool2 pays with is the person's choice.
 */
export function payMethodsSignText(methods: unknown, at: number): string {
  return JSON.stringify([
    ['at', at],
    ['methods', JSON.stringify(methods)],
    ['t', 'dool2-pay-methods/v1'],
  ])
}
