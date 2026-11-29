// The daemon's relay bridge: the path that lets a REAL phone (a separate device, over the internet) pair and sign
// approvals without the daemon opening any inbound port. The daemon connects OUTWARD to a relay (ADR 0012) as the
// "pc" party of its own room, and speaks the small pairing/approval RPC (@dool2/protocol/pair-rpc) with phones that
// join the same room. Every message is end-to-end encrypted (e2e.ts): the relay moves ciphertext only — it cannot
// read a card or a secret, and, lacking the phone's device signing key, it cannot forge an approval.
//
// What it does NOT do: it never puts the daemon's loopback admin token on the wire. Pairing is authorized by the
// short CODE the desktop shows (single-use, short-TTL); on success the daemon mints a SCOPED token (capabilities
// `pending`+`approve`+`handoff`+`stop`, bound to that device) and returns it to the phone over the relay. Every later pending/approve
// request carries that scoped token, which can do nothing admin. The daemon's own loopback HTTP guard (http.ts) is
// untouched and stays strict — the phone never touches it.

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { PairInvite } from '@dool2/protocol'
import {
  b64u,
  type DeviceKeys,
  type Envelope,
  generateDevice,
  linkKey,
  open,
  seal,
} from '@dool2/protocol/e2e'
import { LinkClient, type LinkOptions } from '@dool2/protocol/link'
import {
  type Capability,
  HANDOFF_FRAME_KIND,
  type HandoffFrameMsg,
  NOTE_KIND,
  type NoteMsg,
  PAIRING_OFFER_VERSION,
  type PairingOffer,
  type PairRpcCard,
  type PairRpcHandoff,
  type PairRpcRequest,
  type PairRpcResponse,
  PHONE_SCOPE,
  pairingUrl,
  RELAY_RPC_KIND,
} from '@dool2/protocol/pair-rpc'
import type { Agentd, ApprovalCard } from './agentd.js'
import { LegacyPhoneLink } from './legacy-phone.js'

/** Default life of a pairing code once the bridge starts offering it: long enough to scan, short enough to matter. */
const DEFAULT_PAIRING_TTL_MS = 10 * 60_000

/** Wrong codes tolerated before the current pairing code is dead (a fresh one is issued with the next offer). */
const MAX_CODE_FAILURES = 5

/** A fresh 6-digit pairing code from the OS CSPRNG. */
export function newPairingCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

/** The shared end-to-end key type, taken from linkKey so we never name a DOM/global CryptoKey directly. */
type LinkKey = Awaited<ReturnType<typeof linkKey>>

export interface RelayBridgeOptions {
  /** The daemon this bridge pairs phones with and clears approvals through. */
  agentd: Agentd
  /** The relay base URL (http(s)://…). The daemon opens an OUTBOUND WebSocket to it; no inbound port is needed. */
  relayUrl: string
  /**
   * The first short pairing code the desktop shows the user. One-time: spent on the first successful pair, dead after
   * `pairingTtlMs` or five wrong codes; then offer()/pairingCode() issue a fresh random one. Omit to have one generated.
   */
  pairingCode?: string
  /** How long the code stays valid after the bridge starts. Default 10 minutes. */
  pairingTtlMs?: number
  /** The relay identity keypair. Generated (extractable, keychain-style) when omitted. */
  keys?: DeviceKeys
  /** Clock seam (unix ms). Defaults to Date.now. */
  now?: () => number
  /** One-line log sink. */
  log?: (line: string) => void
  /** Mint a scoped token. Defaults to a 32-byte random hex. */
  mintToken?: () => string
  /** WebSocket implementation (Node passes `ws`; the browser uses the global). */
  WebSocketImpl?: LinkOptions['WebSocketImpl']
  /**
   * This PC's name, shown on the phone and put in the v1 PairInvite. Defaults to the hostname. Used by the v1-compat
   * path (legacy-phone.ts) that lets the ALREADY-SHIPPED phone app pair + sign over the same relay.
   */
  pcName?: string
  /**
   * The one-time pairing secret the v1 PairInvite QR carries (the shipped app echoes it in its `pair` message). A
   * random 24-byte base64url value is generated when omitted. This is the v1 analogue of the short `pairingCode` the
   * v2 `pair-rpc` path uses; both are served from the same relay connection.
   */
  legacyPairingSecret?: string
  /** Called after a v1 phone's approval is verified + recorded, so the host can resume the gated action. */
  onLegacyApproved?: (approval: { hash: string; choice?: string }) => void
  /**
   * The engine's vault (the SAME InMemoryVault backing the code hand's vault bridge). Passed to the v1-compat link so
   * the shipped app's vault screen + phone-first login sheets work over the relay without leaking a secret. Omitted =>
   * those messages degrade to an empty list / a clear note.
   */
  vault?: ConstructorParameters<typeof LegacyPhoneLink>[0]['vault']
  /** The daemon store: v1 paired phones and connected marks survive a restart (see LegacyPhoneLink `store`). */
  store?: ConstructorParameters<typeof LegacyPhoneLink>[0]['store']
  /** Lists the service connections the shipped app shows (connected + connectable). Omitted => an empty list. */
  connections?: ConstructorParameters<typeof LegacyPhoneLink>[0]['connections']
  /** Where the store app's problem reports are kept on the PC (ADR 0083). */
  reportDir?: string
  /** This PC app's version, written into a problem report. */
  appVersion?: string
  /** The store app's Feed / Ideas / Goals / Library tabs (phone-life.ts, ADR 0081). */
  life?: ConstructorParameters<typeof LegacyPhoneLink>[0]['life']
}

export interface RelayBridge {
  /** The relay room the phone joins (the daemon's relay device id). */
  readonly room: string
  /** The daemon's X25519 public key (base64url) the phone needs to derive the shared key. */
  readonly boxPub: string
  /** Build the QR/offer the desktop shows: relay + room + boxPub + the current pairing code (call pairingCode() first
   *  to roll a spent/expired/locked code over to a fresh one). */
  offer(): PairingOffer
  /** The offer as the phone-app URL the QR encodes (`<appBaseUrl>/#d2p=…`). */
  offerUrl(appBaseUrl: string): string
  /** The pairing code to show now (a fresh one once the previous was spent, expired or locked by wrong tries). */
  pairingCode(): string
  /** Whether a phone has paired (a device key is registered on the daemon). */
  paired(): boolean
  /** The v1 PairInvite the shipped phone app pairs from (v1-compat path). */
  legacyInvite(): PairInvite
  /** The v1 PairInvite as the BARE base64url(JSON) token the shipped app's `startPairing` reads (no `#d2p=` wrapper). */
  legacyInviteToken(): string
  /** Push a new approval card to any paired v1 phone (as a v1 `approval` message). No-op when none have paired. */
  announceLegacyApproval(card: ApprovalCard): void
  /**
   * Push a proactive note (a routine's or the proactive check's result, ADR 0075) to every phone paired in this run
   * (v2) and into the installed app's conversation (v1). Never to a device that only tried to pair.
   */
  notify(note: Omit<NoteMsg, 't'>): void
  /** Tear down the relay connection. */
  close(): void
}

interface TokenGrant {
  caps: Set<Capability>
  device: string
}

/** Start the daemon's relay bridge: join the relay as the room's PC and serve pairing/approval RPC to phones. */
export async function startRelayBridge(opts: RelayBridgeOptions): Promise<RelayBridge> {
  const now = opts.now ?? Date.now
  const log = opts.log ?? (() => {})
  const mintToken = opts.mintToken ?? (() => randomBytes(32).toString('hex'))
  const keys = opts.keys ?? (await generateDevice(true))

  const ttl = opts.pairingTtlMs ?? DEFAULT_PAIRING_TTL_MS
  let codeState = {
    code: opts.pairingCode ?? newPairingCode(),
    expiresAt: now() + ttl,
    used: false,
    failures: 0,
  }
  const codeLive = (): boolean =>
    !codeState.used && codeState.failures < MAX_CODE_FAILURES && now() <= codeState.expiresAt
  /** The code to show: the current one while it can still pair, else a fresh one. */
  const currentCode = (): string => {
    if (!codeLive()) codeState = { code: newPairingCode(), expiresAt: now() + ttl, used: false, failures: 0 }
    return codeState.code
  }
  /** Scoped tokens the bridge has minted. token -> what it may do + which device it is for. */
  const tokens = new Map<string, TokenGrant>()
  /** Relay ids of phones that paired with a code in this run: the only ones proactive notes go to. */
  const notifyTo = new Set<string>()
  /** Per-phone shared link key, cached by the phone's relay device id. */
  const linkKeys = new Map<string, LinkKey>()
  /** Per-target send sequence number (monotonic, stops replays of our replies). */
  const seq = new Map<string, number>()
  const nextSeq = (to: string): number => {
    const n = (seq.get(to) ?? 0) + 1
    seq.set(to, n)
    return n
  }

  const client = new LinkClient({
    relay: opts.relayUrl,
    role: 'pc',
    keys,
    onEnvelope: (env) => void onEnvelope(env),
    ...(opts.WebSocketImpl ? { WebSocketImpl: opts.WebSocketImpl } : {}),
  })

  // v1-compat: the daemon-side handler for the ALREADY-SHIPPED phone app, sharing this same relay connection and keys.
  // It speaks the v1 envelope kinds (`pair`/`approve-keys`/`decide`) the v2 `pair-rpc` path does not. See legacy-phone.ts.
  const legacy = new LegacyPhoneLink({
    keys,
    agentd: opts.agentd,
    secret: opts.legacyPairingSecret ?? b64u(randomBytes(24)),
    relayUrl: opts.relayUrl,
    send: (env) => client.send(env),
    ...(opts.pcName !== undefined ? { pcName: opts.pcName } : {}),
    ...(opts.onLegacyApproved ? { onApproved: opts.onLegacyApproved } : {}),
    ...(opts.vault ? { vault: opts.vault } : {}),
    ...(opts.store ? { store: opts.store } : {}),
    ...(opts.connections ? { connections: opts.connections } : {}),
    ...(opts.reportDir ? { reportDir: opts.reportDir } : {}),
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    ...(opts.life ? { life: opts.life } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  })

  async function keyFor(env: Envelope): Promise<LinkKey | undefined> {
    const cached = linkKeys.get(env.from)
    if (cached) return cached
    if (typeof env.pub !== 'string') return undefined
    try {
      const k = await linkKey(keys.boxPriv, env.pub, [keys.id, env.from])
      linkKeys.set(env.from, k)
      return k
    } catch {
      return undefined
    }
  }

  async function onEnvelope(env: Envelope): Promise<void> {
    if (env.to !== keys.id) return
    // v1 envelopes (`pair`/`approve-keys`/`decide`/…) carry a different kind than the v2 `pair-rpc`; hand them to the
    // v1-compat link. The v2 path below is untouched.
    if (env.kind !== RELAY_RPC_KIND) return legacy.handle(env)
    const k = await keyFor(env)
    if (!k) return
    let req: PairRpcRequest
    try {
      req = await open<PairRpcRequest>(k, env)
    } catch {
      return // undecryptable: a tampered or mis-keyed envelope is simply dropped
    }
    const res = await dispatch(req, env.from)
    const reply = await seal(
      k,
      { v: 1, from: keys.id, to: env.from, kind: RELAY_RPC_KIND, seq: nextSeq(env.from) },
      res,
    )
    client.send(reply)
  }

  /** Live hand-off views this bridge pushes frames for: `<phone relay id>:<tabId>` -> stop. */
  const watches = new Map<string, () => void>()

  /** Push one hand-off frame (or its end) to a phone, sealed with its link key, as a never-queued live envelope. */
  async function pushFrame(to: string, msg: HandoffFrameMsg): Promise<void> {
    const k = linkKeys.get(to)
    if (!k) return
    const env = await seal(k, { v: 1, from: keys.id, to, kind: HANDOFF_FRAME_KIND, seq: nextSeq(to) }, msg)
    client.send(env)
  }

  /** A frame the relay would refuse (over its message cap) is dropped; the next, smaller one goes. */
  const MAX_FRAME_CHARS = 400_000

  async function handoffWatch(
    req: Extract<PairRpcRequest, { t: 'handoff-watch' }>,
    from: string,
  ): Promise<PairRpcResponse> {
    const key = `${from}:${req.tabId}`
    watches.get(key)?.()
    watches.delete(key)
    if (!req.on) return { rid: req.rid, t: 'handoff-watch', ok: true }
    const handoff = opts.agentd.handoff
    const stop = await handoff.watch(req.tabId, (frame) => {
      if (!frame) {
        watches.delete(key)
        void pushFrame(from, { t: 'handoff-frame', tabId: req.tabId, end: true })
        return
      }
      if (frame.data.length > MAX_FRAME_CHARS) return
      // Page pixels: passed on, never logged.
      void pushFrame(from, { t: 'handoff-frame', tabId: req.tabId, data: frame.data, at: frame.at })
    })
    if (!stop) return { rid: req.rid, t: 'handoff-watch', ok: false, reason: 'not-handed-over' }
    handoff.claim(req.tabId)
    watches.set(key, stop)
    return { rid: req.rid, t: 'handoff-watch', ok: true }
  }

  async function dispatch(req: PairRpcRequest, from: string): Promise<PairRpcResponse> {
    switch (req.t) {
      case 'pair': {
        const r = doPair(req)
        if (r.t === 'paired' && r.ok) notifyTo.add(from)
        return r
      }
      case 'pending': {
        if (!can(req.token, 'pending')) return { rid: req.rid, t: 'pending', ok: false, reason: 'forbidden' }
        return { rid: req.rid, t: 'pending', ok: true, cards: opts.agentd.pending().map(toRpcCard) }
      }
      case 'approve': {
        if (!can(req.token, 'approve')) return { rid: req.rid, t: 'approve', ok: false, reason: 'forbidden' }
        const r = opts.agentd.approve(req.hash, req.signature, now())
        return { rid: req.rid, t: 'approve', ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) }
      }
      case 'stop':
        // The big stop (ADR 0064). It only takes power away, so any paired phone may press it.
        if (!can(req.token, 'stop')) return { rid: req.rid, t: 'stop', ok: false, reason: 'forbidden' }
        return { rid: req.rid, t: 'stop', ok: true, stopped: opts.agentd.stopAll() }
      case 'handoffs': {
        if (!can(req.token, 'handoff')) return { rid: req.rid, t: 'handoffs', ok: false, reason: 'forbidden' }
        const handoffs: PairRpcHandoff[] = opts.agentd.handoff.active().map((h) => ({
          id: h.id,
          tabId: h.tabId,
          reason: h.reason,
          why: h.why,
          owner: h.owner,
        }))
        return { rid: req.rid, t: 'handoffs', ok: true, handoffs }
      }
      case 'handoff-watch':
        if (!can(req.token, 'handoff'))
          return { rid: req.rid, t: 'handoff-watch', ok: false, reason: 'forbidden' }
        return handoffWatch(req, from)
      case 'handoff-input': {
        if (!can(req.token, 'handoff'))
          return { rid: req.rid, t: 'handoff-input', ok: false, reason: 'forbidden' }
        const r = await opts.agentd.handoff.input(Number(req.tabId), req.input)
        return { rid: req.rid, t: 'handoff-input', ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) }
      }
      case 'handoff-done': {
        if (!can(req.token, 'handoff'))
          return { rid: req.rid, t: 'handoff-done', ok: false, reason: 'forbidden' }
        const ok = opts.agentd.handoff.done(Number(req.tabId), 'phone')
        return { rid: req.rid, t: 'handoff-done', ok, ...(ok ? {} : { reason: 'not-handed-over' }) }
      }
      case 'asks': {
        if (!can(req.token, 'pending')) return { rid: req.rid, t: 'asks', ok: false, reason: 'forbidden' }
        return { rid: req.rid, t: 'asks', ok: true, cards: opts.agentd.asks() }
      }
      case 'answer': {
        if (!can(req.token, 'approve')) return { rid: req.rid, t: 'answer', ok: false, reason: 'forbidden' }
        if (req.dismiss === true)
          return { rid: req.rid, t: 'answer', ok: opts.agentd.dismissAsk(String(req.id)) }
        const r = opts.agentd.answer(String(req.id), (Array.isArray(req.answers) ? req.answers : []) as never)
        return { rid: req.rid, t: 'answer', ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) }
      }
      case 'admin':
        // No token minted over the relay carries `admin`, so this is always refused. The scoped phone token cannot
        // drive a turn or change the level — those stay on the daemon's loopback HTTP, which the phone never touches.
        return { rid: req.rid, t: 'admin', ok: false, reason: 'forbidden' }
      default:
        return { rid: (req as { rid?: string }).rid ?? '', t: 'error', reason: 'unknown-request' }
    }
  }

  function doPair(req: Extract<PairRpcRequest, { t: 'pair' }>): PairRpcResponse {
    const fail = (reason: string): PairRpcResponse => ({ rid: req.rid, t: 'paired', ok: false, reason })
    if (typeof req.publicKeyPem !== 'string' || !req.publicKeyPem.includes('PUBLIC KEY')) {
      return fail('public-key-required')
    }
    if (req.publicKeyPem.includes('PRIVATE')) return fail('public-key-only')
    if (codeState.used) return fail('code-used')
    if (now() > codeState.expiresAt) return fail('code-expired')
    if (codeState.failures >= MAX_CODE_FAILURES) return fail('code-locked')
    if (!safeEqualStr(String(req.code), codeState.code)) {
      codeState.failures += 1
      return fail('bad-code')
    }

    const registered = opts.agentd.registerDevice(req.publicKeyPem, req.proof)
    if (!registered.ok) return fail(registered.reason)
    codeState.used = true
    const token = mintToken()
    tokens.set(token, { caps: new Set(PHONE_SCOPE), device: req.deviceId })
    log(`relay paired device ${req.deviceId} — scoped token issued (${PHONE_SCOPE.join('+')})`)
    return { rid: req.rid, t: 'paired', ok: true, token, scope: [...PHONE_SCOPE], deviceId: req.deviceId }
  }

  function can(token: string, cap: Capability): boolean {
    return tokens.get(token)?.caps.has(cap) ?? false
  }

  // Lost-phone recovery (ADR 0065): a forgotten phone's scoped tokens and live views die with it.
  opts.agentd.onDeviceForgotten(() => {
    tokens.clear()
    notifyTo.clear()
    for (const stop of watches.values()) stop()
    watches.clear()
  })

  client.start()

  const offer = (): PairingOffer => ({
    v: PAIRING_OFFER_VERSION,
    relay: opts.relayUrl,
    room: keys.id,
    boxPub: keys.boxPub,
    code: codeState.code,
  })

  return {
    room: keys.id,
    boxPub: keys.boxPub,
    offer,
    offerUrl: (appBaseUrl: string) => pairingUrl(appBaseUrl, offer()),
    pairingCode: currentCode,
    paired: () => opts.agentd.hasDevice(),
    legacyInvite: () => legacy.invite(),
    legacyInviteToken: () => legacy.inviteToken(),
    announceLegacyApproval: (card: ApprovalCard) => legacy.announceApproval(card),
    notify: (note) => {
      const msg: NoteMsg = { t: 'note', ...note }
      for (const to of notifyTo) {
        const k = linkKeys.get(to)
        if (!k) continue
        void seal(k, { v: 1, from: keys.id, to, kind: NOTE_KIND, seq: nextSeq(to) }, msg)
          .then((env) => client.send(env))
          .catch(() => {})
      }
      void legacy.announceNote(note.text)
    },
    close: () => {
      for (const stop of watches.values()) stop()
      watches.clear()
      client.stop()
    },
  }
}

function toRpcCard(card: ApprovalCard): PairRpcCard {
  return {
    hash: card.hash,
    envelope: card.envelope,
    ...(card.expiresAt !== undefined ? { expiresAt: card.expiresAt } : {}),
  }
}

/** Constant-time compare of two short strings (lengths may differ). */
function safeEqualStr(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
