// v1-compat phone link (ADR 0012, 0043). This is the daemon-side handler that lets the ALREADY-SHIPPED Capacitor
// phone app (apps/phone on origin/main) pair with and sign approvals against the v2 daemon, WITHOUT rebuilding the app
// and without touching the relay wire or the e2e crypto (both byte-identical between v1 and v2). The v2 relay bridge
// (relay-bridge.ts) speaks the new `pair-rpc` protocol; this sits alongside it and speaks the v1 envelope kinds the
// shipped app sends: `pair`, `approve-keys`, `decide`, plus the CONVERSATION subset (`hello`/`ping`, `conversation`,
// `ask`, `cancel`/`conversation-cancel`, the `conversation-accept`/`continue`/`unqueue` queue controls, `use-agent`).
// It is a reduced port of apps/daemon/src/link.ts (PhoneLink): pairing + approval + chat, plus service CONNECTIONS,
// phone-first LOGIN sheets and the VAULT (vault/profile) — the "Dool2 does it, the person only logs in" flow (ADR
// 0011/0014/0041/0047). Secrets the user types on the phone go phone->vault only; the AI sees only masked summaries.
// The remote screen (`screen`/`remote`) serves only a tab handed to the person for a CAPTCHA or an identity check
// (ADR 0056, handoff.ts). Store app notifications (`app-push`, ADR 0080)
// are generic wake-ups sealed with the phone's own key (app-push.ts).
//
// Chat core: a `conversation` request is answered with the current ConversationState (history + busy + queued), and an
// `ask` runs one v2 engine turn (Agentd.send) whose events are mapped to the v1 `stream` shape the app renders so the
// phone shows live activity, not just the final answer (see #onEvent): `thinking` -> a "reasoning" status line, a
// `code`-hand `tool_call` -> a human Korean work step derived from the snippet (open a page / press / read the screen,
// wording from @dool2/protocol/rich codeHandLabel), `text` chunks -> the streamed answer, the final answer -> a `saved`
// assistant message then `end`, all framed by `conversation-status` (busy -> idle). Approvals still surface as cards
// (announceApproval -> `decide` -> approveVerified), unchanged, now with a short status leading into them. The v2 engine has no external abort seam yet, so
// a `cancel` stops streaming to the phone and clears busy immediately; the in-flight turn finishes but its output is
// dropped (a true mid-turn engine abort is a later PR, see the PR note).
//
// The crucial difference from the v2 approvals path: the v1 app signs a FREE-TEXT approval string
// (`approvalSignText`) with a P-256 secp256r1 secure-chip key (`SHA256withECDSA`), or, on a phone with no chip keys,
// with its Ed25519 pairing key — NOT the Ed25519-over-envelope-hash the v2 daemon verifies. So this module verifies
// the v1 signature itself (verifyP256 / verifyText from @dool2/protocol/e2e, both present and identical on v2) and,
// only on success, resumes the real gated action through Agentd.approveVerified(). The v2 signed-over-hash path
// (Agentd.approve) is left untouched.
//
// Secrets never cross this layer: envelopes carry only the public facts of an action (label, amount, site), and the
// v1 app knows no daemon token — pairing binds the phone's device key, and approvals ride the phone's own signature.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { hostname } from 'node:os'
import { recipientParts } from '@dool2/approvals'
import type { ActionTier, MessageImage } from '@dool2/core'
import type { Lang } from '@dool2/i18n'
import type {
  ApprovalView,
  ConversationState,
  DaemonStreamEvent,
  DeviceChangeView,
  HandoffRecord,
  InfoRequestView,
  LoginRequestView,
  PairInvite,
  PcHealth,
  PcToPhone,
  PhoneToPc,
  StepDetail,
  StoredMessage,
} from '@dool2/protocol'
import { type ConnectionItem, connectUrl, SocialProviderSchema, socialLabel } from '@dool2/protocol/connect'
import {
  b64u,
  type DeviceKeys,
  deviceId,
  type Envelope,
  LINK_VERSION,
  linkKey,
  open,
  SeqGuard,
  seal,
  verifyP256,
  verifyText,
} from '@dool2/protocol/e2e'
import {
  approvalSignText,
  approveKeysSignText,
  capSignText,
  deviceChangeSignText,
  vaultOpSignText,
} from '@dool2/protocol/link'
import { appNote, codeHandLabel, workStatus } from '@dool2/protocol/rich'
import type { Agentd, AgentdEvent, ApprovalCard, StopSummary } from './agentd.js'
import { type PushKind, type PushSender, sendAppPush, validAppPush } from './app-push.js'
import { type PhoneCopy, phoneCopy } from './locales/phone.js'
import { phoneImage } from './phone-image.js'
import { LifeActionError, type PhoneLife } from './phone-life.js'
import { panelView } from './phone-panel.js'
import { PhoneSettings } from './phone-settings.js'
import { SideThreads } from './side-threads.js'
import { looksSignedIn, startSocialSignIn } from './social-connect.js'
import { type DaemonStore, type StoredPhone, WriteThroughMap, WriteThroughSet } from './store.js'
import type { InMemoryVault } from './vault.js'

/** The thread id the shipped app's MAIN conversation runs under. Anything not in `state.threads` (we send none) and
 *  not the open side thread is treated as the main chat by the app (threads.ts isSideThread), so a stable constant is
 *  enough: every `stream`/`conversation` reply carries it and the app routes it to the main conversation screen. */
const MAIN_THREAD = 'main'

/** How many conversation messages one `conversation` reply carries by default (the shipped app asks with no limit). */
const CONV_DEFAULT_LIMIT = 60
const CONV_MAX_LIMIT = 200

/** The shipped app caps a sent message at 4000 chars (apps/daemon link.ts `ask`); mirror it so replies match. */
const ASK_MAX = 4000

/**
 * How many prior chat messages (user + assistant) one turn carries into the engine as context, newest-biased. Bounds
 * the prompt so a long conversation does not grow it without limit; ~20 messages is roughly ten exchanges, enough for
 * a short follow-up ("that one, not the other") to resolve without re-sending the whole history.
 */
const HISTORY_MAX = 20

/** A P-256 approve-key as SPKI DER in base64url (~122 chars). The same guard the v1 daemon used (apps/daemon link.ts). */
const SPKI_RE = /^[\w-]{100,200}$/

/** How long a signed v1 request (`approve-keys`) may be in the past/future before it is a stale replay. */
const FRESH_MS = 120_000

/** How long a v1 pairing secret stays valid after it is issued. */
export const PAIRING_SECRET_TTL_MS = 10 * 60_000
/** Wrong pairing secrets tolerated before the current one is dead (a new one is issued with the next invite). */
export const PAIRING_MAX_FAILURES = 5

/** How long a new phone waits for the paired phone's go-ahead to take over (ADR 0079). */
export const DEVICE_CHANGE_TTL_MS = 10 * 60_000

/** The highest spending cap a phone may set, in won (a typo guard; the org cap still applies on top). */
const CAP_MAX_KRW = 100_000_000

/** How long a mid-task login / info request the phone has not answered stays open before it is dropped as stale. */
const REQUEST_TTL_MS = 5 * 60_000

/** Cap on a phone-sent credential / field value (mirrors apps/daemon link.ts: 200 for id/value, 500 for password). */
const USERNAME_MAX = 200
const PASSWORD_MAX = 500

/**
 * The operations a paired phone may ask for over the relay, and what each needs (S10/S11). Anything not listed is
 * dropped before dispatch. `signed` = a fresh, single-use signature by the phone's secure-chip key over the exact
 * request (vaultOpSignText); a phone with no chip key cannot do it. Everything else is `paired`: the e2e channel
 * of a paired phone is enough (reads, chat, and the approvals/keys that carry their own signatures).
 */
export const REMOTE_OPERATIONS: Readonly<Record<string, 'paired' | 'signed'>> = {
  hello: 'paired',
  ping: 'paired',
  'approve-keys': 'paired',
  decide: 'paired',
  conversation: 'paired',
  ask: 'paired',
  cancel: 'paired',
  'conversation-cancel': 'paired',
  'conversation-unqueue': 'paired',
  'conversation-accept': 'paired',
  'conversation-continue': 'paired',
  'use-agent': 'paired',
  // Side chats and the Dool2 panel (ADR 0082): the person's own conversations and a read of what Dool2 knows and
  // does. Forgetting a noted line is the person's choice and can be told again, so a paired phone may do it.
  thread: 'paired',
  'side-new': 'paired',
  'side-delete': 'paired',
  task: 'paired',
  panel: 'paired',
  'memory-remove': 'paired',
  // The store app's notification address (ADR 0042/0080): a token and the phone's own key, nothing to act on.
  'app-push': 'paired',
  // A card that asks the person (ADR 0063): an answer is the person's words, not a signature; the gate still decides.
  'card-answer': 'paired',
  connections: 'paired',
  connect: 'paired',
  'connect-login': 'paired',
  'connect-social': 'paired',
  login: 'paired',
  signup: 'paired',
  forgot: 'paired',
  'info-answer': 'paired',
  'vault-get': 'paired',
  'vault-set': 'signed',
  'vault-delete': 'signed',
  'vault-reveal': 'signed',
  // The full-auto spending cap and a hand-over to a new phone (ADR 0079): chip-signed like the vault operations.
  'spending-cap': 'signed',
  'device-change': 'signed',
  // Settings rows (ADR 0083). Raising the level, payment methods and start over need the chip signature; lowering
  // the level, a PC name, forgetting a site's payment choice and a problem report only take power away or say things.
  level: 'signed',
  'auto-approve': 'signed',
  'pay-methods-set': 'signed',
  reset: 'signed',
  'pay-choice-forget': 'paired',
  'rename-pc': 'paired',
  report: 'paired',
  'profile-get': 'paired',
  'profile-set': 'paired',
  'profile-clear': 'paired',
  // The Feed, Ideas, Goals and Library tabs (ADR 0081): reads, the person's own notes and routines, and the files
  // Dool2 saved. A library delete moves the file to .trash (undoable on the PC), so these stay `paired`.
  life: 'paired',
  'life-page': 'paired',
  'life-item': 'paired',
  'life-action': 'paired',
  'file-chunk': 'paired',
  // The remote screen of a tab handed to the person (ADR 0056): a frame and input, only for a tab handed over now.
  screen: 'paired',
  remote: 'paired',
  // The fields-only view of that same tab (ADR 0084): only for a tab handed over now, only into the fields it listed.
  form: 'paired',
  'form-fill': 'paired',
}

/** The shared end-to-end key type, taken from linkKey so we never name a DOM/global CryptoKey directly. */
type LinkKey = Awaited<ReturnType<typeof linkKey>>

/** A phone paired over the v1-compat path. Mirrors the fields of @dool2/protocol PairedPhone this layer needs. */
interface LegacyPhone {
  id: string
  name: string
  /** The phone's X25519 public key (base64url), from the pairing envelope header, used to seal replies. */
  boxPub: string
  /** The phone's Ed25519 pairing public key (base64url). Verifies text signatures when there are no chip keys. */
  signPub: string
  /** The phone's P-256 secure-chip approval keys (SPKI base64url), registered via `approve-keys` (ADR 0043). */
  approveKeys?: { plain: string; pay?: string }
  /** Whether a money approval must use the `pay` key (true once a pay key is registered). */
  payConfirm?: boolean
  /** The store app's notification address (ADR 0042/0080). */
  appPush?: { token: string; key: string }
}

/**
 * The turn answering now. `aborted` is flipped by a `cancel` so its streamed output is dropped. `thinking` coalesces a
 * run of `thinking` events into a single reasoning status line: it is set when that line is shown and cleared by the next
 * tool/text/block, so a thinking pause after an action shows the line again (Dool2 thinking between steps).
 */
interface TurnState {
  aborted: boolean
  thinking?: boolean
  /** The finish check is judging the answer now (the app keeps it in the progress card, `checking`). */
  checking?: boolean
}

export interface LegacyPhoneLinkOptions {
  /** The relay identity keypair — the SAME keys the relay bridge joined the room with (shared transport). */
  keys: DeviceKeys
  /** The daemon this links phones to: registers the device, holds pending approvals, resumes approved actions. */
  agentd: Agentd
  /**
   * The first pairing secret carried in the v1 PairInvite QR; the phone echoes it in its `pair` message. It is
   * one-time: spent by the first successful pairing, dead after {@link PAIRING_SECRET_TTL_MS} or
   * {@link PAIRING_MAX_FAILURES} wrong tries, and then invite() issues a fresh random one.
   */
  secret: string
  /** The relay base URL, put in the invite so the phone connects to the same relay (PairInvite.r). */
  relayUrl: string
  /** Send a sealed envelope out over the relay (the relay bridge passes its LinkClient.send here). */
  send: (env: Envelope) => void
  /** This PC's name, shown on the phone and put in the invite. Defaults to the hostname. */
  pcName?: string
  /** Called after a valid `approve` decision is verified and recorded, so the host can resume the gated action. */
  onApproved?: (approval: { hash: string; choice?: string }) => void
  /**
   * The engine's vault (the SAME InMemoryVault that backs the code hand's vault bridge). When set, the link serves the
   * phone-facing vault screen (vault-get/set/delete/reveal) over the relay WITHOUT ever leaking a secret, and wires the
   * phone-first login seam: a mid-task `fillLogin` with no stored credential shows a login sheet on the phone, the
   * phone's `login`/`connect-login` goes straight into this vault, and the running turn continues. Omitted => the
   * vault/login messages degrade to an empty list / a clear note (the app does not break).
   */
  vault?: InMemoryVault
  /**
   * Lists the service connections the phone shows (connected + connectable, from the service cards, ADR 0014). Read at
   * call time so a freshly downloaded card pack is seen. Omitted => an empty list (v2 ships no connect cards yet; the
   * app still renders the screen, just with nothing to connect — see the PR note).
   */
  connections?: () => ConnectionItem[] | Promise<ConnectionItem[]>
  /** How long an unanswered mid-task login/info request stays open. Defaults to {@link REQUEST_TTL_MS}. */
  requestTtlMs?: number
  /** The language for the short result messages the phone shows. Defaults to Korean (the reference copy). */
  lang?: Lang
  /** Clock seam (unix ms). Defaults to Date.now. */
  now?: () => number
  /** One-line log sink. */
  log?: (line: string) => void
  /**
   * The daemon store (store.ts). When given, paired phones and the connected marks are loaded from it and written
   * back on every change, so a pairing and a connection survive a restart. Omitted => in memory only.
   */
  store?: Pick<
    DaemonStore,
    'phones' | 'savePhone' | 'deletePhone' | 'connected' | 'setConnected' | 'setting' | 'saveSetting'
  > &
    Partial<Pick<DaemonStore, 'sideThreads' | 'saveSideThread' | 'deleteSideThread'>>
  /** Where "report a problem" files are kept on the PC (ADR 0083). Omitted => the phone hears it cannot be kept. */
  reportDir?: string
  /** This PC app's version, written into a problem report. */
  appVersion?: string
  /** The Feed / Ideas / Goals / Library tabs (phone-life.ts, ADR 0081). Omitted -> those tabs stay empty. */
  life?: PhoneLife
  /**
   * Hands one sealed wake-up to the relay's /push (ADR 0080). Defaults to the official relay; tests inject a fake.
   * The notification carries only a generic line per kind; the content is fetched over the link once the app opens.
   */
  pushSender?: PushSender
}

/**
 * The v1-compat phone link. Construct it with the relay bridge's keys + send, feed it every non-`pair-rpc` envelope
 * (handle), and announce new approval cards (announceApproval) so a connected v1 phone sees them. It verifies v1
 * approvals and resumes them through Agentd.approveVerified().
 */
export class LegacyPhoneLink {
  readonly #keys: DeviceKeys
  readonly #agentd: Agentd
  /** The current one-time v1 pairing secret and its state (issued at, spent, wrong tries). */
  #pairing: { secret: string; issuedAt: number; used: boolean; failures: number }
  readonly #relayUrl: string
  readonly #send: (env: Envelope) => void
  /** The settings rows the store app shows (level, payment methods, start over, PC name, report; ADR 0083). */
  readonly #settings: PhoneSettings
  readonly #onApproved: ((approval: { hash: string; choice?: string }) => void) | undefined
  readonly #vault: InMemoryVault | undefined
  readonly #connections: (() => ConnectionItem[] | Promise<ConnectionItem[]>) | undefined
  readonly #copy: PhoneCopy
  readonly #lang: Lang
  readonly #requestTtlMs: number
  readonly #now: () => number
  readonly #log: (line: string) => void
  readonly #life: PhoneLife | undefined
  /** The last life-state broadcast, awaited by the action that caused it so its reply comes in order. */
  #lifeSent: Promise<void> | undefined
  readonly #pushSender: PushSender
  /** Things a wake-up was already sent for (approval hashes, card ids…), so a repeat announce does not buzz twice. */
  readonly #pushed = new Set<string>()

  /** Side chats apart from the main chat (ADR 0082). */
  readonly #side: SideThreads

  /** The v1 paired phones (public keys only). Written through to the daemon store when one is given. */
  readonly #phones: Map<string, LegacyPhone>
  readonly #store: LegacyPhoneLinkOptions['store']
  readonly #keyCache = new Map<string, LinkKey>()
  readonly #guard = new SeqGuard()
  /** Per-phone chain of outgoing sends, so messages leave in the order they were sent. */
  readonly #sendChains = new Map<string, Promise<void>>()
  /** Per-target outgoing sequence number (monotonic; stops replays of our replies, as the v2 bridge does). */
  readonly #outSeq = new Map<string, number>()
  /**
   * The EXACT ApprovalView sent to the phone, keyed by its id (the envelope hash). The phone signs
   * approvalSignText(view, …) over the view it received, so verification must recompute the text from this same view —
   * never a freshly rebuilt one with a different createdAt. Built once per hash and reused thereafter.
   */
  readonly #views = new Map<string, ApprovalView>()
  /** Signatures already used for a signed vault operation (per phone), so a captured one cannot be replayed. */
  readonly #usedVaultSigs = new Map<string, number>()
  /**
   * New phones waiting for the paired phone's go-ahead (ADR 0079): the pairing envelope's keys and name, held until
   * the paired phone signs `device-change` or the request expires. Public keys only.
   */
  readonly #deviceChanges = new Map<
    string,
    { view: DeviceChangeView; id: string; boxPub: string; signPub: string; name: string; at: number }
  >()

  /**
   * The main conversation, kept in memory for this session so a reconnecting app can restore it with a `conversation`
   * request. Only the chat the app renders lives here (user + assistant messages); the v2 engine itself is stateless
   * per turn, so this is the daemon's phone-visible record, not the engine's.
   */
  readonly #messages: StoredMessage[] = []
  /** Monotonic counter for stable StoredMessage ids within the session (the app dedupes by id). */
  #msgSeq = 0
  /** Whether a turn is answering now (the app shows a "working" status). */
  #busy = false
  /** Messages the app sent while a turn was answering, waiting their turn (texts, in order). */
  #queued: string[] = []
  /** The photo a queued message carries (ADR 0084), by its text, until its turn runs. */
  readonly #queuedImages = new Map<string, MessageImage>()
  /** The turn answering now, if any. See {@link TurnState}. */
  #turn: TurnState | undefined

  /** Service ids the user marked connected from the phone (merged into the connections list). In-memory this session. */
  readonly #connected: Set<string>
  /** The user's profile ("my info"): non-secret key→value. Returned masked; held here for the phone settings screen. */
  readonly #profile = new Map<string, string>()
  /** Open login requests awaiting the phone (a login sheet is showing), keyed by request id. */
  readonly #pendingLogins = new Map<
    string,
    {
      view: LoginRequestView
      resolve: (id: string | undefined) => void
      timer: ReturnType<typeof setTimeout>
      /** The phone-run turn that asked (a mid-task fill). Cancelling that turn cancels the request. */
      turn?: TurnState
    }
  >()
  /** Open info requests awaiting the phone (otp / pick an account / a prompt), keyed by request id. */
  readonly #pendingInfos = new Map<
    string,
    {
      view: InfoRequestView
      resolve: (value: string | undefined) => void
      timer: ReturnType<typeof setTimeout>
      turn?: TurnState
    }
  >()
  /**
   * Hidden follow-up turns waiting for the current turn to end: the "the login you asked for is saved now, carry on"
   * message after a mid-task login sheet was answered. Not shown as a user message on the phone.
   */
  #resumes: string[] = []
  /** The phones being told about the last big stop (awaited by the phone's own stop, so its reply comes in order). */
  #stopping: Promise<void> | undefined
  /** One-tap sign-ins handed to the person now: service id -> tab (ADR 0084). */
  readonly #socialTabs = new Map<string, number>()
  /** Monotonic counter for stable login/info request ids within the session. */
  #reqSeq = 0

  constructor(opts: LegacyPhoneLinkOptions) {
    const store = opts.store
    this.#phones = store
      ? new WriteThroughMap<string, LegacyPhone>(
          store.phones().map((p): [string, LegacyPhone] => [p.id, p]),
          (_id, phone) => store.savePhone(phone),
          (id) => store.deletePhone(id),
        )
      : new Map()
    this.#connected = store
      ? new WriteThroughSet<string>(store.connected(), (id, on) => store.setConnected(id, on))
      : new Set()
    this.#store = store
    this.#keys = opts.keys
    this.#agentd = opts.agentd
    this.#pairing = { secret: opts.secret, issuedAt: (opts.now ?? Date.now)(), used: false, failures: 0 }
    this.#relayUrl = opts.relayUrl
    this.#send = opts.send
    this.#onApproved = opts.onApproved
    this.#vault = opts.vault
    this.#connections = opts.connections
    this.#copy = phoneCopy(opts.lang)
    this.#lang = opts.lang ?? 'ko'
    this.#requestTtlMs = opts.requestTtlMs ?? REQUEST_TTL_MS
    this.#now = opts.now ?? Date.now
    this.#log = opts.log ?? (() => {})
    const sideStore =
      store?.sideThreads && store.saveSideThread && store.deleteSideThread
        ? {
            sideThreads: store.sideThreads.bind(store),
            saveSideThread: store.saveSideThread.bind(store),
            deleteSideThread: store.deleteSideThread.bind(store),
          }
        : undefined
    this.#side = new SideThreads({
      agentd: this.#agentd,
      broadcast: (body) => this.#broadcast(body),
      announceApproval: (card) => this.announceApproval(card),
      onChange: () => void this.#broadcastState(),
      ...(sideStore ? { store: sideStore } : {}),
      ...(opts.lang ? { lang: opts.lang } : {}),
      now: this.#now,
      log: this.#log,
    })
    this.#life = opts.life
    // A new note, a routine change or a finished idea search: every phone gets the fresh tabs.
    this.#life?.onChange(() => {
      if (this.#phones.size)
        this.#lifeSent = this.#broadcast({ kind: 'life', state: (this.#life as PhoneLife).state() })
    })
    this.#pushSender = opts.pushSender ?? ((reg, msg) => sendAppPush(reg, msg))
    this.#settings = new PhoneSettings(
      {
        agentd: this.#agentd,
        copy: this.#copy,
        store,
        vault: this.#vault,
        chipRefusal: (phone, text, msg) => this.#chipRefusal(phone as LegacyPhone, text, msg),
        reply: (phone, body) => this.#send2(phone as LegacyPhone, body),
        broadcastState: () => this.#broadcastState(),
        clearConversation: () => this.#clearConversation(),
        clearConnected: () => {
          for (const id of [...this.#connected]) this.#connected.delete(id)
        },
        reportDir: opts.reportDir,
        appVersion: opts.appVersion,
        now: this.#now,
        log: this.#log,
      },
      opts.pcName || hostname().replace(/\.local$/, ''),
    )
    // Wire the phone-first login seam: when the engine's vault bridge needs a login it does not hold, it asks the
    // phone through this link (a login sheet) WITHOUT waiting, and the phone's reply goes straight into this same
    // vault; then a follow-up turn does the fill (see #askLoginForTurn). The vault bridge reads the requester off the
    // vault, so passing the vault is all it takes.
    this.#vault?.setLoginRequester((ctx) => this.#askLoginForTurn(ctx.url))
    // The big stop (ADR 0064), from any screen: this link drops its turn, sheets and queue, then tells every phone.
    this.#agentd.addStopper(() => {
      // A turn this link started counts as stopped even if the engine had not begun it yet.
      const turn = this.#turn !== undefined
      return { turn, requests: this.#stopLocal() }
    })
    this.#agentd.onStopped((summary) => {
      this.#stopping = this.#afterStop(summary)
    })
    // Cards that ask the person (ADR 0063): every open card goes to the installed app as it opens or closes.
    this.#agentd.onAsksChanged(() => {
      const cards = this.#agentd.asks()
      void this.#broadcast({ kind: 'ask-cards', cards })
      for (const card of cards) this.#wake('ask', `ask:${card.id}`, '#t=main')
    })
    // Lost-phone recovery (ADR 0065): the forgotten phone is no longer paired here either.
    this.#agentd.onDeviceForgotten(() => {
      for (const id of [...this.#phones.keys()]) this.#phones.delete(id)
      this.#keyCache.clear()
    })
    // A tab handed to the person shows as a "do this yourself" card in the conversation; its button opens the remote
    // screen. The record carries no secret: the tab id and Dool2's own words for the step.
    this.#agentd.handoff.onChange((change) => {
      if (change.type !== 'start') return
      const record: HandoffRecord = { kind: 'handoff', tabId: change.view.tabId, reason: change.view.reason }
      const message = this.#addMessage('tool', JSON.stringify(record))
      void this.#broadcastStream({ type: 'saved', message })
      this.#wake('handoff', `handoff:${change.view.tabId}:${message.id}`, '#t=main')
    })
  }

  /** The v1 PairInvite the desktop encodes into a QR for the shipped app's `startPairing`. */
  invite(): PairInvite {
    if (!this.#pairingSecretLive()) {
      this.#pairing = { secret: b64u(randomBytes(24)), issuedAt: this.#now(), used: false, failures: 0 }
    }
    return {
      pc: this.#keys.id,
      k: this.#keys.boxPub,
      s: this.#pairing.secret,
      n: this.#settings.pcName,
      r: this.#relayUrl,
    }
  }

  /** Whether the current pairing secret can still pair a phone (unspent, unexpired, under the wrong-try limit). */
  #pairingSecretLive(): boolean {
    const p = this.#pairing
    return !p.used && p.failures < PAIRING_MAX_FAILURES && this.#now() - p.issuedAt <= PAIRING_SECRET_TTL_MS
  }

  /** The invite as the BARE base64url(JSON) token the shipped app's scanner/`startPairing` reads (no `#d2p=` wrapper). */
  inviteToken(): string {
    return b64u(new TextEncoder().encode(JSON.stringify(this.invite())))
  }

  /** Whether at least one v1 phone has paired. */
  paired(): boolean {
    return this.#phones.size > 0
  }

  /**
   * Handle one inbound relay envelope whose kind is NOT the v2 `pair-rpc`. Mirrors apps/daemon link.ts `receive`:
   * `pair` goes through the pairing path (its own key derivation); any other kind is opened with the paired phone's
   * key, checked for a matching kind and a fresh sequence number, then dispatched. Anything unparseable is dropped.
   */
  async handle(env: Envelope): Promise<void> {
    if (env.to !== this.#keys.id || env.v !== LINK_VERSION) return
    if (env.kind === 'pair') return this.#receivePair(env)
    const phone = this.#phones.get(env.from)
    if (!phone) return // unpaired device
    let msg: PhoneToPc
    try {
      msg = await open<PhoneToPc>(await this.#keyFor(phone.id, phone.boxPub), env)
    } catch {
      return
    }
    if (msg.kind !== env.kind) return
    if (!this.#guard.accept(phone.id, env.seq)) return
    await this.#dispatch(phone, msg)
  }

  /** Build an ApprovalView for a card and push it to every paired phone as a v1 `approval` message (ADR 0012). */
  /**
   * A proactive note (a routine's or the proactive check's result, ADR 0075) lands in the installed app's conversation
   * as an assistant message, the one way that app shows Dool2 speaking first. No-op when no phone has paired.
   */
  async announceNote(text: string): Promise<void> {
    if (this.#phones.size === 0 || !text.trim()) return
    const message = this.#addMessage('assistant', text.trim())
    await this.#broadcastStream({ type: 'saved', message })
    this.#wake('note', `note:${message.id}`, '#t=main')
  }

  async announceApproval(card: ApprovalCard): Promise<void> {
    const view = this.#viewFor(card)
    this.#wake('approval', `approval:${card.hash}`, `#a=${card.hash}`)
    await Promise.all(
      [...this.#phones.values()].map((phone) => this.#send2(phone, { kind: 'approval', approval: view })),
    )
  }

  // --- pairing -------------------------------------------------------------------------------------------------------

  async #receivePair(env: Envelope): Promise<void> {
    if (typeof env.pub !== 'string') return
    let msg: Extract<PhoneToPc, { kind: 'pair' }>
    try {
      msg = await open(await linkKey(this.#keys.boxPriv, env.pub, [this.#keys.id, env.from]), env)
    } catch {
      return
    }
    // Constant-time secret compare, then prove the device id is derived from the signing key it hands over (so the
    // relay cannot register a key for a room it does not own). Exactly the v1 daemon's two checks.
    // The secret is one-time: spent, expired or past the wrong-try limit means no pairing until a new invite.
    if (!this.#pairingSecretLive()) return
    const a = Buffer.from(String(msg.secret))
    const b = Buffer.from(this.#pairing.secret)
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.#pairing.failures += 1
      return
    }
    if ((await deviceId(msg.signPub)) !== env.from) return
    // A different key than the one already paired would replace the key that signs payments. The shipped v1 app cannot
    // send a device-change proof, so a second/replacement phone is refused here; re-pairing the same phone is fine.
    const registered = this.#agentd.registerDevice(msg.signPub)
    if (!registered.ok) {
      // Another phone holds the payment key. The shipped app cannot sign the Ed25519 change proof, so the paired
      // phone decides with its chip key instead (ADR 0079): hold the new phone and ask. Nothing changes until then.
      if (registered.reason === 'proof-required' && this.#askDeviceChange(env, msg)) {
        this.#pairing.used = true
        return
      }
      this.#log(`v1 pairing refused: ${registered.reason}`)
      return
    }

    const phone: LegacyPhone = {
      id: env.from,
      name: String(msg.name ?? 'Phone').slice(0, 40),
      boxPub: env.pub,
      signPub: msg.signPub,
    }
    // The raw Ed25519 device key was registered with the daemon above (converted to SPKI PEM there) so hasDevice() is
    // true and the v2 paths stay uniform. The v1 phone's own approvals ride its secure-chip keys, verified here.
    this.#phones.set(phone.id, phone)
    this.#pairing.used = true
    this.#log(`v1 phone paired: ${phone.name} (${phone.id.slice(0, 8)}…)`)
    await this.#send2(phone, { kind: 'paired', pcName: this.#settings.pcName })
    await this.#sendState(phone)
  }

  // --- messages ------------------------------------------------------------------------------------------------------

  async #dispatch(phone: LegacyPhone, msg: PhoneToPc): Promise<void> {
    // Code allow-list of remote operations: an unlisted kind never reaches a handler.
    if (!Object.hasOwn(REMOTE_OPERATIONS, msg.kind)) return
    switch (msg.kind) {
      case 'hello':
        // The app's first message after the relay is ready (and again after every turn ends): reply with the current
        // state (so it leaves "connecting" and shows pending cards) and a health frame (so it can say how the PC is).
        // The phone app is open, so a message may follow: start the AI ahead of it (ADR 0073).
        void this.#agentd.prewarm()
        await this.#sendState(phone)
        return this.#send2(phone, { kind: 'health', health: this.#health() })
      case 'ping':
        // Sent every minute while the app is open. A cheap health reply keeps the "connected" status honest.
        return this.#send2(phone, { kind: 'health', health: this.#health() })
      case 'approve-keys':
        return this.#receiveApproveKeys(phone, msg)
      case 'decide':
        return this.#receiveDecide(phone, msg)
      case 'conversation':
        // A history fetch (on connect, on resync, and "load earlier"): reply with the current ConversationState.
        return this.#sendConversation(phone, msg)
      case 'ask':
        // A side chat's message goes to that chat (ADR 0082); anything else is the main chat.
        if (this.#side.has(msg.threadId))
          return this.#side.ask(msg.threadId as string, String(msg.text ?? ''))
        // The user sent a message. Run one v2 turn and stream it back in the v1 shape (or queue it if already busy).
        return this.#receiveAsk(msg)
      case 'cancel':
        if (this.#side.has(msg.threadId)) return this.#side.cancel(msg.threadId)
        return this.#cancel()
      case 'conversation-cancel':
        // Stop the run now. The engine has no external abort seam yet, so this stops streaming + clears busy; the
        // in-flight turn finishes internally but its output is dropped (see the module header / PR note).
        return this.#cancel()
      case 'conversation-unqueue':
        return this.#unqueue(typeof msg.text === 'string' ? msg.text : '')
      case 'conversation-accept':
      case 'conversation-continue':
        // v2 has no finish-check draft / "left" state (ADR 0027 is a v1 concept), so there is nothing to accept or
        // continue here. Re-broadcast the current status so the app stays consistent; a later PR wires the real
        // lifecycle if v2 grows one.
        return this.#broadcastStatus()
      case 'app-push':
        return this.#receiveAppPush(phone, msg)
      case 'thread': {
        const t = this.#side.get(String(msg.id))
        if (t) return this.#send2(phone, { kind: 'thread', ...t })
        return
      }
      case 'side-new': {
        const thread = this.#side.create()
        return this.#send2(phone, { kind: 'thread', thread, messages: [] })
      }
      case 'side-delete':
        this.#side.remove(String(msg.id))
        return
      case 'task':
        // A background task's card: stop it. v2 tasks have no draft to take (ADR 0062), so `accept` only refreshes.
        if (msg.action === 'stop') this.#agentd.cancelTask(String(msg.id))
        return this.#sendPanel(phone)
      case 'panel':
        return this.#sendPanel(phone)
      case 'memory-remove':
        this.#agentd.forget(String(msg.id))
        return this.#sendPanel(phone)
      case 'use-agent':
        // The v2 daemon runs the single brain it was constructed with; switching the AI is not wired yet. Acknowledge
        // with the current state (the app expects a `state` reply) so the picker does not hang. (A later PR.)
        return this.#sendState(phone)
      case 'connections':
        return this.#send2(phone, { kind: 'connections', services: await this.#listConnections() })
      case 'connect':
        return this.#receiveConnect(phone, msg)
      case 'connect-login':
        return this.#receiveConnectLogin(phone, msg)
      case 'connect-social':
        return this.#receiveConnectSocial(phone, msg)
      case 'login':
        return this.#receiveLogin(phone, msg)
      case 'signup':
      case 'forgot':
        // "Sign me up" / "I don't know my account": close the login sheet being waited on so the turn can move past it
        // (v2 has no auto signup / id-recovery yet; the turn continues with a clear note). Cancels by site/origin host.
        return this.#cancelLoginForSite(typeof msg.site === 'string' ? msg.site : '')
      case 'info-answer':
        return this.#receiveInfoAnswer(msg)
      case 'vault-get':
        return this.#send2(phone, { kind: 'vault', entries: this.#vault?.phoneEntries() ?? [] })
      case 'vault-set':
      case 'vault-delete':
        return this.#receiveVaultEdit(phone, msg)
      case 'vault-reveal':
        return this.#receiveVaultReveal(phone, msg)
      case 'card-answer':
        return this.#receiveCardAnswer(phone, msg)
      case 'spending-cap':
        return this.#receiveSpendingCap(phone, msg)
      case 'device-change':
        return this.#receiveDeviceChange(phone, msg)
      case 'level':
        return this.#settings.level(phone, msg)
      case 'auto-approve':
        return this.#settings.autoApprove(phone, msg)
      case 'pay-methods-set':
        return this.#settings.payMethodsSet(phone, msg)
      case 'pay-choice-forget':
        return this.#settings.payChoiceForget(phone, msg)
      case 'reset':
        return this.#settings.reset(phone, msg)
      case 'rename-pc':
        return this.#settings.rename(phone, msg)
      case 'report':
        return this.#settings.report(phone, msg)
      case 'profile-get':
      case 'profile-set':
      case 'profile-clear':
        return this.#receiveProfile(phone, msg)
      case 'life':
      case 'life-page':
      case 'life-item':
      case 'life-action':
      case 'file-chunk':
        return this.#receiveLife(phone, msg)
      case 'screen':
        return this.#sendScreen(phone, Number(msg.tabId))
      case 'remote':
        return this.#receiveRemote(phone, msg)
      case 'form':
      case 'form-fill':
        return this.#receiveForm(phone, msg)
      default:
        return
    }
  }

  // --- the Feed / Ideas / Goals / Library tabs (ADR 0081) ----------------------------------------------------------

  async #receiveLife(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'life' | 'life-page' | 'life-item' | 'life-action' | 'file-chunk' }>,
  ): Promise<void> {
    const life = this.#life
    switch (msg.kind) {
      case 'life':
        if (!life) return
        return this.#send2(phone, { kind: 'life', state: life.state() })
      case 'life-page': {
        if (!life) return
        const before = typeof msg.before === 'string' ? msg.before.slice(0, 160) : undefined
        const limit = Number(msg.limit) || undefined
        const at = before ? { before } : {}
        if (msg.list === 'library') {
          const tab = msg.tab === 'files' ? 'files' : 'made'
          const p = life.libraryPage({ ...at, ...(limit ? { limit } : {}), tab })
          return this.#send2(phone, { kind: 'life-page', list: 'library', tab, ...at, ...p })
        }
        const kinds = Array.isArray(msg.kinds) ? msg.kinds.slice(0, 7) : []
        const p = life.feedPage({ ...at, ...(limit ? { limit } : {}), ...(kinds.length ? { kinds } : {}) })
        return this.#send2(phone, {
          kind: 'life-page',
          list: 'feed',
          ...at,
          ...(kinds.length ? { kinds } : {}),
          ...p,
        })
      }
      case 'life-item': {
        const id = String(msg.id).slice(0, 120)
        const item = life?.libraryItem(id)
        return this.#send2(phone, { kind: 'life-item', id, ...(item ? { item } : {}) })
      }
      case 'file-chunk': {
        const id = String(msg.id).slice(0, 120)
        const offset = Math.max(0, Math.floor(Number(msg.offset) || 0))
        const path = typeof msg.path === 'string' && msg.path ? msg.path.slice(0, 1000) : undefined
        const r = life ? life.fileChunk(id, offset, path) : { error: 'not-found' }
        // File bytes are passed on, never logged.
        return this.#send2(phone, { kind: 'file-chunk', id, offset, ...r })
      }
      case 'life-action': {
        if (!life) return
        const { kind: _k, ...action } = msg
        try {
          // The state reaches every phone through onChange; this phone gets it in order after its own action.
          await life.act(action as Parameters<PhoneLife['act']>[0])
        } catch (e) {
          const reason = e instanceof LifeActionError ? e.message : 'failed'
          this.#log(`life action ${action.action} refused: ${reason}`)
          await this.#send2(phone, { kind: 'error', message: this.#copy.lifeRefused(reason) })
          return this.#send2(phone, { kind: 'life', state: life.state() })
        }
        return this.#lifeSent
      }
    }
  }

  // --- remote screen (ADR 0056) -------------------------------------------------------------------------------------

  /**
   * One frame of a tab handed to the person. The shipped app pulls frame by frame while the remote screen is open; the
   * hand-off keeps a screencast running meanwhile and returns its latest frame. A tab that is not handed over now gets
   * an error line instead of a picture. Frames are passed on, never logged.
   */
  async #sendScreen(phone: LegacyPhone, tabId: number): Promise<void> {
    const handoff = this.#agentd.handoff
    if (!Number.isInteger(tabId) || !handoff.get(tabId))
      return this.#send2(phone, { kind: 'screen', tabId, error: this.#copy.screenNotHanded })
    handoff.claim(tabId)
    const frame = await handoff.frame(tabId)
    if (!frame) return this.#send2(phone, { kind: 'screen', tabId, error: this.#copy.screenUnavailable })
    return this.#send2(phone, { kind: 'screen', tabId, shot: frame.data })
  }

  /**
   * The person's input on the remote screen. tap/text/key/scroll go into that tab only, and only while it is handed
   * over; `done` gives the tab back and the waiting turn continues. `view`/`leave` (a phone-sized layout) are not
   * needed by the screencast and are answered with a fresh frame.
   */
  async #receiveRemote(phone: LegacyPhone, msg: Extract<PhoneToPc, { kind: 'remote' }>): Promise<void> {
    const tabId = Number(msg.tabId)
    const handoff = this.#agentd.handoff
    if (msg.action === 'done') {
      handoff.done(tabId, 'phone')
      return
    }
    if (msg.action === 'tap' || msg.action === 'text' || msg.action === 'key' || msg.action === 'scroll') {
      await handoff.input(tabId, {
        action: msg.action,
        ...(msg.x !== undefined ? { x: msg.x } : {}),
        ...(msg.y !== undefined ? { y: msg.y } : {}),
        ...(msg.text !== undefined ? { text: msg.text } : {}),
        ...(msg.key !== undefined ? { key: msg.key } : {}),
        ...(msg.dy !== undefined ? { dy: msg.dy } : {}),
      })
    }
    return this.#sendScreen(phone, tabId)
  }

  /**
   * The fields-only view (ADR 0084): `form` lists the handed-over tab's fields and buttons; `form-fill` types the
   * person's values into exactly those fields, presses the named button, then sends a fresh frame and form. The values
   * go into the page only: they are not logged, kept or shown to Dool2.
   */
  async #receiveForm(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'form' } | { kind: 'form-fill' }>,
  ): Promise<void> {
    const tabId = Number(msg.tabId)
    const handoff = this.#agentd.handoff
    if (!Number.isInteger(tabId) || !handoff.get(tabId))
      return this.#send2(phone, { kind: 'form', tabId, error: this.#copy.screenNotHanded })
    if (msg.kind === 'form-fill') {
      const r = await handoff.formFill(tabId, msg.values, msg.press)
      if (!r.ok) return this.#send2(phone, { kind: 'form', tabId, error: this.#copy.screenUnavailable })
      // A press may have changed the screen: a fresh frame first, then the form of the page as it is now.
      await this.#sendScreen(phone, tabId)
    }
    const f = await handoff.form(tabId)
    return this.#send2(
      phone,
      f.ok
        ? { kind: 'form', tabId, form: f.form }
        : { kind: 'form', tabId, error: this.#copy.screenUnavailable },
    )
  }

  // --- conversation --------------------------------------------------------------------------------------------------

  /** A minimal, truthful PcHealth so the app can show "connected" instead of guessing the PC is silent. */
  #health(): PcHealth {
    return { at: this.#now(), issues: [], lagMs: 0, load: 0, agents: 1 }
  }

  /**
   * The running conversation as engine history: the visible user + assistant chat text, oldest first, capped to the
   * most recent HISTORY_MAX messages. `tool`/`system` rows (never produced here, but allowed by StoredMessage) are
   * dropped, so only the chat the user actually saw is carried — no tool JSON, no internal events, no secrets.
   */
  #history(): { role: 'user' | 'assistant'; content: string }[] {
    const chat = this.#messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }))
    return chat.slice(Math.max(0, chat.length - HISTORY_MAX))
  }

  /** The current conversation as the app reads it (ConversationState). */
  #conversationState(limit: number): ConversationState {
    const n = Math.min(limit, this.#messages.length)
    const messages = this.#messages.slice(this.#messages.length - n)
    return {
      messages,
      busy: this.#busy,
      queued: [...this.#queued],
      hasMore: this.#messages.length > n,
    }
  }

  /** Answer a `conversation` history fetch. `before` is echoed back as the app expects; our in-memory log is small, so
   *  paging just returns the most recent `limit` messages (the app merges by id and dedupes). */
  async #sendConversation(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'conversation' }>,
  ): Promise<void> {
    const before = typeof msg.before === 'string' ? msg.before.slice(0, 80) : undefined
    const limit = Math.min(Math.max(Number(msg.limit) || CONV_DEFAULT_LIMIT, 1), CONV_MAX_LIMIT)
    return this.#send2(phone, {
      kind: 'conversation',
      state: this.#conversationState(limit),
      ...(before ? { before } : {}),
    })
  }

  /** The user sent a message. Queue it if a turn is already answering; otherwise run it now. */
  async #receiveAsk(msg: Extract<PhoneToPc, { kind: 'ask' }>): Promise<void> {
    const text = String(msg.text ?? '').slice(0, ASK_MAX)
    if (!text) return
    // A photo the person attached (ADR 0084), checked by its bytes; one that is not a picture is dropped.
    const image = phoneImage(msg.image)
    if (this.#busy) {
      // A turn is answering: hand the message to it mid-turn (ADR 0049) so it changes course now. Only when no turn
      // can take it (it is just finishing) does it wait in the queue for the next turn. A message with a photo waits
      // for its own turn: a mid-turn message carries text only.
      if (image) {
        this.#queued.push(text)
        this.#queuedImages.set(text, image)
        return this.#broadcastStatus()
      }
      if (this.#agentd.steer(text)) {
        const user = this.#addMessage('user', text)
        return this.#broadcastStream({ type: 'saved', message: user })
      }
      this.#queued.push(text)
      return this.#broadcastStatus()
    }
    return this.#runTurn(text, image ? { image } : {})
  }

  /**
   * Run one v2 engine turn for `text` and stream it to every paired phone in the v1 shape. The user message is saved
   * first (so the app's optimistic "sending" bubble resolves), then Agentd.send's events are mapped to `stream`
   * messages, then the assistant answer is saved and the turn is closed with `end`. `conversation-status` frames busy.
   */
  async #runTurn(text: string, opts: { hidden?: boolean; image?: MessageImage } = {}): Promise<void> {
    const turn: TurnState = { aborted: false }
    this.#turn = turn
    this.#busy = true

    // Capture the conversation so far — BEFORE appending this new user message — as history for the engine turn, so the
    // brain remembers the back-and-forth instead of answering each phone message in isolation. The new message is sent
    // separately (as `text`) and the engine appends it after the history; the assistant answer is saved to #messages
    // below, so the NEXT turn's history includes both this message and this answer.
    const history = this.#history()

    // A hidden follow-up (a resume after a login sheet) is not something the person typed, so it is not saved or shown.
    if (!opts.hidden) {
      const user = this.#addMessage('user', text)
      await this.#broadcastStream({ type: 'saved', message: user })
    }
    await this.#broadcastStatus()

    let answer = ''
    // Stopped while the messages above were going out: the engine turn never starts.
    if (turn.aborted) return
    // Events are mapped one after another, so the work line keeps the turn's order even when a step first updates
    // the status (checking) and then names itself.
    let mapped: Promise<void> = Promise.resolve()
    try {
      await this.#agentd.send(text, {
        history,
        ...(opts.image ? { images: [opts.image] } : {}),
        onEvent: (ev) => {
          mapped = mapped
            .then(() =>
              this.#onEvent(turn, ev, (chunk) => {
                answer += chunk
              }),
            )
            .catch(() => {})
        },
      })
    } catch (err) {
      this.#log(`v1 chat turn failed: ${(err as Error).message}`)
    }
    await mapped

    // Finalize. On a cancel we already cleared busy and sent `end`, and we drop the (now meaningless) answer.
    if (!turn.aborted) {
      if (answer) {
        const assistant = this.#addMessage('assistant', answer)
        await this.#broadcastStream({ type: 'saved', message: assistant })
        this.#wake('done', `done:${assistant.id}`, '#t=main')
      }
      await this.#broadcastStream({ type: 'end' })
      this.#busy = false
      this.#turn = undefined
      await this.#broadcastStatus()
    }

    // Drain the next queued message (if any), whether this turn ended normally or was cancelled. A resume after a
    // login goes first: it continues the task the person already asked for.
    const resume = this.#resumes.shift()
    if (resume !== undefined) return this.#runTurn(resume, { hidden: true })
    const next = this.#queued.shift()
    if (next !== undefined) {
      const image = this.#queuedImages.get(next)
      this.#queuedImages.delete(next)
      await this.#broadcastStatus()
      await this.#runTurn(next, image ? { image } : {})
    }
  }

  /**
   * Map one v2 turn event to the v1 wire so the shipped app shows live activity, not just the final answer. The app
   * renders a "work line" under the assistant: a step list it builds from `stream` `agent` `tool` events (its label is
   * `doing(title)`, which appends a progressive suffix, so a title is a bare Korean verb stem) and the streamed `text` as the answer,
   * framed busy/idle by `conversation-status` (owned by {@link #runTurn}). Korean wording lives in
   * @dool2/protocol/rich (workStatus, codeHandLabel), not inline here (ADR 0029). We map:
   *   - `thinking`      -> one reasoning status step per thinking run (coalesced; no chain-of-thought crosses the wire).
   *   - `tool_call`     -> a human Korean step. For the `code` hand it is derived from what the snippet does (open a
   *                        page, press, read the screen, fetch data…); never the raw code, a ref, a typed value, or a
   *                        full URL — only a short host for the "how it worked" sheet. Other tools keep their own label.
   *   - `text`          -> a streamed assistant chunk, accumulated for the saved answer (coalesced by the engine).
   *   - `approvalNeeded`-> a short "waiting for approval" status that leads into the signable card (announceApproval).
   *   - `blocked`       -> a short status for a hard-cap refusal (the reason itself is internal, kept off the wire).
   *   - `status`        -> thinking / checking (also `conversation-status.checking`) / continuing / compacting steps.
   *   - `contract`      -> "working out what to do"; `finish_check` pass -> "wrapping up"; `handoff` start -> waiting.
   * `tool_result`, `gate` (its user-facing outcome rides `approvalNeeded`/`blocked`), `notice`, `draft` and `turn_end`
   * stay internal: the shipped work line has no shape for per-step done/failed or a free status, and {@link #runTurn}
   * already clears busy and closes the stream when the turn ends. Once the turn is cancelled, nothing more is forwarded.
   * No secrets or tool JSON cross this layer: every step carries a fixed Korean phrase and, at most, a masked host.
   */
  async #onEvent(turn: TurnState, ev: AgentdEvent, appendAnswer: (chunk: string) => void): Promise<void> {
    if (turn.aborted) return
    switch (ev.type) {
      case 'text':
        if (!ev.text) return
        turn.thinking = false
        appendAnswer(ev.text)
        return this.#broadcastStream({ type: 'agent', event: { type: 'text', delta: ev.text } })
      case 'thinking':
        // Dool2 is reasoning before it acts: show one status line for the run (the app also dedups a repeated line).
        if (turn.thinking) return
        turn.thinking = true
        return this.#broadcastStep({ title: workStatus('thinking') })
      case 'tool_call': {
        turn.thinking = false
        const code = codeOf(ev.args)
        if (code !== undefined) {
          const { label, host } = codeHandLabel(code)
          return this.#broadcastStep({ title: label, ...(host ? { detail: [{ k: 'url', v: host }] } : {}) })
        }
        // A non-code tool (a service tool): let the app label it from the tool name, and send no args (no secrets).
        return this.#broadcastStep({ name: ev.name })
      }
      case 'approvalNeeded':
        // The signable card is the lasting surface; a short live status leads the eye into it.
        turn.thinking = false
        await this.#broadcastStep({ title: workStatus('awaitingApproval') })
        return this.announceApproval(ev.card)
      case 'blocked':
        // A hard-cap refusal: a short status the user understands (the answer text that follows says more).
        turn.thinking = false
        return this.#broadcastStep({ title: workStatus('blocked') })
      case 'status':
        // The engine's in-place progress (ADR 0053): thinking / checking / continuing / compacting.
        if (ev.phase === 'thinking') {
          if (turn.thinking) return
          turn.thinking = true
          return this.#broadcastStep({ title: workStatus('thinking') })
        }
        turn.thinking = false
        if (ev.phase === 'checking') {
          turn.checking = true
          await this.#broadcastStatus()
          return this.#broadcastStep({ title: workStatus('checking') })
        }
        if (ev.phase === 'continuing') {
          turn.checking = false
          await this.#broadcastStatus()
          return this.#broadcastStep({ title: workStatus('continuing') })
        }
        return this.#broadcastStep({ title: workStatus('compacting') })
      case 'contract':
        // The task contract (ADR 0052): a "working out what to do" step. Its text stays internal.
        turn.thinking = false
        return this.#broadcastStep({ title: workStatus('planning') })
      case 'finish_check':
        // A verdict: pass -> wrapping up; continue -> the `continuing` status says it; skip/stuck stay internal.
        if (ev.outcome !== 'pass') return
        turn.thinking = false
        turn.checking = false
        await this.#broadcastStatus()
        return this.#broadcastStep({ title: workStatus('wrappingUp') })
      case 'ask':
        // The card itself reaches the phone through onAsksChanged; the work line says Dool2 waits for the answer.
        turn.thinking = false
        return this.#broadcastStep({ title: workStatus('awaitingAnswer') })
      case 'handoff':
        // The hand-off card itself is a saved tool message (see the constructor); the work line says it waits.
        if (ev.state !== 'start') return
        turn.thinking = false
        return this.#broadcastStep({ title: workStatus('handoff') })
      default:
        // tool_result / notice / gate / draft / turn_end: not part of the shipped app's live work line (see above).
        return
    }
  }

  /**
   * Push one work-line step to every paired phone as the v1 `stream` `agent` `tool` shape the app renders. `title` is a
   * bare Korean stem the app turns into a progressive phrase; we send `name: 'code'` and an empty `input` so no raw args, code,
   * or URL reach the wire (the app derives the step's place from the name, which for `code` is Dool2's own work, and
   * never from secrets). A non-code tool passes its real name so the app can label it from its own tool table.
   */
  async #broadcastStep(step: { title?: string; name?: string; detail?: StepDetail[] }): Promise<void> {
    return this.#broadcastStream({
      type: 'agent',
      event: {
        type: 'tool',
        name: step.name ?? 'code',
        input: {},
        ...(step.title ? { title: step.title } : {}),
        ...(step.detail ? { detail: step.detail } : {}),
      },
    })
  }

  /**
   * The phone's stop button is the big stop (ADR 0064): the running turn and its sub-agents, waiting approvals, hand-offs,
   * sign-in sheets and queued messages all stop at once. The link's own part runs in its stopper; the phones are told
   * in {@link #afterStop}.
   */
  async #cancel(): Promise<void> {
    this.#agentd.stopAll()
    await this.#stopping
  }

  /**
   * This link's part of the big stop: drop the running turn's output, close every open sign-in / info sheet (an answer
   * arriving later must not start a fill nobody wants), and forget queued and hidden follow-up messages. Returns how
   * many sheets it closed.
   */
  #stopLocal(): number {
    if (this.#turn) this.#turn.aborted = true
    let closed = 0
    for (const [id, pending] of this.#pendingLogins) {
      clearTimeout(pending.timer)
      this.#pendingLogins.delete(id)
      pending.resolve(undefined)
      closed++
    }
    for (const [id, pending] of this.#pendingInfos) {
      clearTimeout(pending.timer)
      this.#pendingInfos.delete(id)
      pending.resolve(undefined)
      closed++
    }
    this.#resumes = []
    this.#queued = []
    this.#queuedImages.clear()
    this.#turn = undefined
    this.#busy = false
    return closed
  }

  /** After a big stop: close the stream, refresh state (the cards are gone) and say in the chat what was stopped. */
  async #afterStop(summary: StopSummary): Promise<void> {
    await this.#broadcastStream({ type: 'end' })
    await this.#broadcastStatus()
    await this.#broadcastState()
    const note = this.#copy.stopped(summary)
    if (note) {
      const message = this.#addMessage('user', appNote(note))
      await this.#broadcastStream({ type: 'saved', message })
    }
  }

  /** Remove a still-queued message (the app's "take back" on a line not yet read). */
  async #unqueue(text: string): Promise<void> {
    const t = text.slice(0, ASK_MAX)
    const i = this.#queued.indexOf(t)
    if (i >= 0) this.#queued.splice(i, 1)
    if (!this.#queued.includes(t)) this.#queuedImages.delete(t)
    return this.#broadcastStatus()
  }

  /** Start over (ADR 0083): forget the conversation the phones show, and send them the empty one. */
  async #clearConversation(): Promise<void> {
    this.#messages.length = 0
    this.#queued = []
    this.#resumes = []
    await Promise.all(
      [...this.#phones.values()].map((phone) =>
        this.#send2(phone, { kind: 'conversation', state: this.#conversationState(CONV_DEFAULT_LIMIT) }),
      ),
    )
  }

  #addMessage(role: StoredMessage['role'], text: string): StoredMessage {
    const message: StoredMessage = {
      id: `m${++this.#msgSeq}`,
      threadId: MAIN_THREAD,
      role,
      text,
      createdAt: new Date(this.#now()).toISOString(),
    }
    this.#messages.push(message)
    return message
  }

  // --- connections ---------------------------------------------------------------------------------------------------

  /** The connection list the phone shows: the provider's cards (connected + connectable), with this session's marks. */
  async #listConnections(): Promise<ConnectionItem[]> {
    const base = (await this.#connections?.()) ?? []
    return base.map((item) =>
      this.#connected.has(item.card.id) && !item.connectedAt
        ? { ...item, connectedAt: new Date(this.#now()).toISOString() }
        : item,
    )
  }

  /** The service card for an id, from the connections provider (for the site to bind a stored login to). */
  async #cardFor(id: string): Promise<ConnectionItem | undefined> {
    return (await this.#listConnections()).find((c) => c.card.id === id)
  }

  /**
   * A `connect` action from the phone. `mark`/`unmark` toggle this session's connected marks; `start` begins a
   * phone-first connection (asks the phone for the id/password and stores it in the vault when it answers). `open`,
   * `verify` and `chat` need PC Chrome / the remote screen, which is out of scope for THIS PR — they degrade quietly.
   */
  async #receiveConnect(phone: LegacyPhone, msg: Extract<PhoneToPc, { kind: 'connect' }>): Promise<void> {
    const id = String(msg.id)
    switch (msg.action) {
      case 'mark':
        this.#connected.add(id)
        return this.#send2(phone, { kind: 'connections', services: await this.#listConnections() })
      case 'unmark':
        this.#connected.delete(id)
        return this.#send2(phone, { kind: 'connections', services: await this.#listConnections() })
      case 'start': {
        // Phone-first (ADR 0041): ask the phone for the login and store it in the vault when it answers, then mark
        // connected. Runs in the background (the login sheet is already on the phone); the connection list refreshes
        // on its reply. A card without a site cannot be bound, so it degrades to a clear result.
        const item = await this.#cardFor(id)
        const origin = item?.card ? connectUrl(item.card) : undefined
        if (!origin) {
          return this.#send2(phone, {
            kind: 'connect-result',
            id,
            ok: false,
            message: this.#copy.connectCantStart,
          })
        }
        void this.requestLogin({ url: origin, connect: true, serviceId: id }).then(async (newId) => {
          if (newId) this.#connected.add(id)
          await this.#broadcast({ kind: 'connections', services: await this.#listConnections() })
        })
        return
      }
      case 'verify': {
        // [I'm logged in] on the remote screen of a one-tap sign-in: give the tab back; the check runs on its end.
        const tabId = this.#socialTabs.get(id)
        if (tabId !== undefined) this.#agentd.handoff.done(tabId, 'phone')
        return
      }
      default:
        // open / chat: the connect card's chat flow is not on v2; the phone's connect sheet covers it.
        return
    }
  }

  /**
   * `connect-social` (ADR 0084): open the service's sign-in page, press the provider's button and hand the tab to the
   * person, then tell the phone which tab to show (`connect-opened`). When the hand-off ends, the page is read once:
   * signed in -> connected; else a clear result. Dool2 never sees or types the provider password.
   */
  async #receiveConnectSocial(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'connect-social' }>,
  ): Promise<void> {
    const id = String(msg.id)
    const c = this.#copy
    const fail = (message: string) => this.#send2(phone, { kind: 'connect-result', id, ok: false, message })
    const provider = SocialProviderSchema.safeParse(msg.provider)
    const item = await this.#cardFor(id)
    if (!provider.success || !item) return fail(c.socialNotOffered)
    const card = item.card
    const label = socialLabel(provider.data, this.#lang)
    const started = await startSocialSignIn(
      this.#agentd.handoff,
      card,
      provider.data,
      c.socialReason(label, card.name),
    )
    if (!started.ok) return fail(started.reason === 'not-offered' ? c.socialNotOffered : c.socialNotReady)
    this.#socialTabs.set(id, started.tabId)
    await this.#send2(phone, { kind: 'connect-opened', id, tabId: started.tabId })
    void started.done.then(async (end) => {
      this.#socialTabs.delete(id)
      if (end.outcome !== 'done') return
      const text = await this.#agentd.handoff.pageText(started.tabId)
      if (!looksSignedIn(text, card, c.signedInWords)) return void fail(c.socialNotSignedIn)
      this.#connected.add(id)
      await this.#broadcast({ kind: 'connect-result', id, ok: true, message: c.connected })
      await this.#broadcast({ kind: 'connections', services: await this.#listConnections() })
    })
  }

  /**
   * `connect-login`: the id/password the user put in the connect sheet. The secret goes straight into the vault (bound
   * to the service's site), NEVER to the AI, then the service is marked connected and any login request waiting on
   * that site is resolved so a running turn continues. Mirrors apps/daemon link.ts `connectLogin`.
   */
  async #receiveConnectLogin(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'connect-login' }>,
  ): Promise<void> {
    const id = String(msg.id)
    const username = String(msg.username ?? '').slice(0, USERNAME_MAX)
    const password = String(msg.password ?? '').slice(0, PASSWORD_MAX)
    const item = await this.#cardFor(id)
    const site = item?.card.site
    if (!this.#vault || !site) {
      return this.#send2(phone, {
        kind: 'connect-result',
        id,
        ok: false,
        message: this.#copy.connectUnavailable,
      })
    }
    this.#vault.upsertLogin({ site, username, password, ...policyOf(msg.accessPolicy) })
    this.#connected.add(id)
    // Resolve a login request waiting on this site (e.g. a mid-task fillLogin), so the running turn resumes.
    this.#resolveLoginForSite(site)
    this.#log(`v1 connect-login stored for ${id} (secret -> vault, never the AI)`)
    await this.#send2(phone, { kind: 'connect-result', id, ok: true, message: this.#copy.connected })
    await this.#broadcast({ kind: 'connections', services: await this.#listConnections() })
  }

  // --- login / info (mid-task phone-first, ADR 0011/0014/0041) -------------------------------------------------------

  /**
   * Ask the phone for a login mid-task: show a login sheet (`login-request`), and resolve once the phone sends
   * `login`/`connect-login` with the credentials — which are stored in the vault (never the AI) — to the NEW item's
   * id. This is the seam the engine's vault bridge calls (wired in the constructor) so Dool2 keeps going instead of
   * giving up; a connector/skill can call it too. Resolves to undefined on cancel/timeout.
   */
  async requestLogin(ctx: {
    url: string
    connect?: boolean
    serviceId?: string
  }): Promise<string | undefined> {
    // Nobody to ask: answer at once instead of leaving a request open that no phone will ever see.
    if (this.#phones.size === 0) return undefined
    return new Promise<string | undefined>((resolve) => this.#openLogin(ctx, resolve))
  }

  /**
   * The vault bridge's mid-task seam: put a login sheet on the phone for `url` and return at once (true = a sheet is
   * open, false = no phone is paired). It never waits — the sandbox run that asked is short, and a late answer must
   * not fill a page the turn has already left. When the phone answers, the login is stored in the vault and, if the
   * request came from a phone-run turn that was not cancelled, a hidden follow-up turn continues the task; that turn's
   * fillLogin re-reads the tab and re-checks the URL binding, so a login only ever fills inside an active turn.
   */
  #askLoginForTurn(url: string): boolean {
    if (this.#phones.size === 0) return false
    const site = hostOf(url)
    for (const pending of this.#pendingLogins.values()) {
      if (pending.view.site === site) return true // a sheet for this site is already showing
    }
    const turn = this.#turn
    this.#openLogin(
      { url },
      (newId) => {
        if (!newId || !turn || turn.aborted) return
        // Internal note to the engine (not user-facing copy): what happened and what is possible next.
        this.#resume(
          `The login for ${site} that the person entered on their phone is saved in the vault now. Carry on with the task; vault.fillLogin can fill it on that site.`,
        )
      },
      turn,
    )
    return true
  }

  /** Run a hidden follow-up turn now, or right after the turn that is answering. */
  #resume(text: string): void {
    if (this.#busy) {
      this.#resumes.push(text)
      return
    }
    void this.#runTurn(text, { hidden: true })
  }

  /** Open one login request on every paired phone, resolved by its answer, a cancel, or the timeout (undefined). */
  #openLogin(
    ctx: { url: string; connect?: boolean },
    resolve: (id: string | undefined) => void,
    turn?: TurnState,
  ): void {
    const id = `lr${++this.#reqSeq}`
    const now = this.#now()
    const site = hostOf(ctx.url)
    const view: LoginRequestView = {
      id,
      tabId: -1,
      origin: ctx.url,
      site,
      status: 'pending',
      ...(ctx.connect ? { connect: true } : {}),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.#requestTtlMs).toISOString(),
    }
    const timer = setTimeout(() => {
      if (this.#pendingLogins.delete(id)) {
        resolve(undefined)
        void this.#broadcastState()
      }
    }, this.#requestTtlMs)
    if (typeof timer === 'object' && 'unref' in timer) timer.unref()
    this.#pendingLogins.set(id, { view, resolve, timer, ...(turn ? { turn } : {}) })
    void this.#broadcast({ kind: 'login-request', request: view })
    this.#wake('login', `login:${id}`, '#t=main')
    void this.#broadcastState()
  }

  /**
   * Ask the phone for one value mid-task (a verification code, a pick, a prompt) and resolve to what it sends through
   * `info-answer` (undefined on cancel/timeout). Available for connectors/skills that need a person during a turn; the
   * value goes into that field only and is not stored or shown to the AI. Mirrors v1 `info-request`/`info-answer`.
   */
  async requestInfo(req: Omit<InfoRequestView, 'id' | 'status' | 'expiresAt'>): Promise<string | undefined> {
    if (this.#phones.size === 0) return undefined
    const turn = this.#turn
    const id = `ir${++this.#reqSeq}`
    const view: InfoRequestView = {
      ...req,
      id,
      status: 'pending',
      expiresAt: new Date(this.#now() + this.#requestTtlMs).toISOString(),
    }
    return new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => {
        if (this.#pendingInfos.delete(id)) {
          resolve(undefined)
          void this.#broadcastState()
        }
      }, this.#requestTtlMs)
      if (typeof timer === 'object' && 'unref' in timer) timer.unref()
      this.#pendingInfos.set(id, { view, resolve, timer, ...(turn ? { turn } : {}) })
      void this.#broadcast({ kind: 'info-request', request: view })
      this.#wake('info', `info:${id}`, '#t=main')
      void this.#broadcastState()
    })
  }

  /** A `login` reply from the phone: store the id/password in the vault and resume the turn that asked for it. */
  async #receiveLogin(phone: LegacyPhone, msg: Extract<PhoneToPc, { kind: 'login' }>): Promise<void> {
    const reqId = String(msg.id)
    const pending = this.#pendingLogins.get(reqId)
    const username = String(msg.username ?? '').slice(0, USERNAME_MAX)
    const password = String(msg.password ?? '').slice(0, PASSWORD_MAX)
    if (!pending || !this.#vault) {
      return this.#send2(phone, {
        kind: 'login-done',
        id: reqId,
        ok: false,
        message: this.#copy.loginExpired,
      })
    }
    clearTimeout(pending.timer)
    this.#pendingLogins.delete(reqId)
    const newId = this.#vault.upsertLogin({
      site: pending.view.site,
      username,
      password,
      ...policyOf(msg.accessPolicy),
    })
    pending.resolve(newId)
    this.#log(`v1 login stored (secret -> vault, never the AI); turn resumes`)
    // Success is reflected in the refreshed state (the sheet closes); a login-done also tells the sheet it is saved.
    await this.#broadcast({ kind: 'login-done', id: reqId, ok: true, message: this.#copy.loginSaved })
    await this.#broadcastState()
  }

  /** An `info-answer` from the phone: feed the value back into the waiting request so the turn continues. */
  async #receiveInfoAnswer(msg: Extract<PhoneToPc, { kind: 'info-answer' }>): Promise<void> {
    const id = String(msg.id)
    const pending = this.#pendingInfos.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.#pendingInfos.delete(id)
    pending.resolve(typeof msg.value === 'string' ? msg.value : undefined)
    await this.#broadcast({ kind: 'info-done', id })
    await this.#broadcastState()
  }

  /** Resolve a pending login request bound to `site` (host-matched) with its freshly stored item — the turn resumes. */
  #resolveLoginForSite(site: string): void {
    const host = hostOf(`https://${site}`)
    for (const [id, pending] of this.#pendingLogins) {
      if (hostOf(`https://${pending.view.site}`) !== host) continue
      clearTimeout(pending.timer)
      this.#pendingLogins.delete(id)
      const item = this.#vault?.phoneEntries().find((e) => hostOf(e.origin) === host)
      pending.resolve(item?.id)
    }
  }

  /** Cancel any login request bound to `site` (the user chose sign-up / "I don't know my account"). Turn gets undefined. */
  #cancelLoginForSite(site: string): void {
    const host = hostOf(site.includes('://') ? site : `https://${site}`)
    for (const [id, pending] of this.#pendingLogins) {
      if (host && hostOf(`https://${pending.view.site}`) !== host) continue
      clearTimeout(pending.timer)
      this.#pendingLogins.delete(id)
      pending.resolve(undefined)
    }
    void this.#broadcastState()
  }

  // --- vault + profile (ADR 0011/0026; secrets never cross to the AI, only masked views over the relay) -------------

  /**
   * Check a signed vault operation (set / delete / reveal) from the phone: the phone must have a secure-chip key, the
   * signature must be by that key (the `pay` key when one is registered, since it needs the phone lock) over the exact
   * request at a fresh `at`, and unused. Returns undefined when it holds, else the machine reason. Every outcome is
   * written to the vault's remote audit log by the caller.
   */
  async #vaultOpRefusal(
    phone: LegacyPhone,
    op: 'set' | 'delete' | 'reveal',
    id: string,
    msg: { at?: unknown; sig?: unknown; key?: unknown },
    values: { username?: string; password?: string } = {},
  ): Promise<'no-chip-key' | 'bad-signature' | undefined> {
    const keys = phone.approveKeys
    if (!keys) return 'no-chip-key'
    const at = Number(msg.at)
    const sig = typeof msg.sig === 'string' ? msg.sig : ''
    if (!sig || !Number.isFinite(at) || Math.abs(this.#now() - at) > FRESH_MS) return 'bad-signature'
    // Prune spent signatures past the freshness window; one still inside it cannot be used twice.
    for (const [k, t] of this.#usedVaultSigs)
      if (Math.abs(this.#now() - t) > FRESH_MS) this.#usedVaultSigs.delete(k)
    const used = `${phone.id}:${sig}`
    if (this.#usedVaultSigs.has(used)) return 'bad-signature'
    const spki = keys.pay ?? keys.plain
    if (!(await verifyP256(spki, vaultOpSignText(op, id, at, values), sig))) return 'bad-signature'
    this.#usedVaultSigs.set(used, at)
    return undefined
  }

  /** `vault-set` (edit id/password) or `vault-delete`. Chip-signed (see {@link REMOTE_OPERATIONS}); audit-logged. */
  async #receiveVaultEdit(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'vault-set' | 'vault-delete' }>,
  ): Promise<void> {
    const id = String(msg.id).slice(0, 60)
    const c = this.#copy
    let message: string
    if (!this.#vault) {
      message = c.vaultUnavailable
    } else {
      const op = msg.kind === 'vault-delete' ? 'delete' : 'set'
      const str = (v: unknown): string | undefined =>
        typeof v === 'string' && v ? v.slice(0, PASSWORD_MAX) : undefined
      const username = msg.kind === 'vault-set' ? str(msg.username) : undefined
      const password = msg.kind === 'vault-set' ? str(msg.password) : undefined
      const values = { ...(username ? { username } : {}), ...(password ? { password } : {}) }
      const refusal = await this.#vaultOpRefusal(phone, op, id, msg, values)
      if (refusal) {
        this.#vault.recordRemoteOp({ phone: phone.id, op, id, ok: false, reason: refusal })
        message = refusal === 'no-chip-key' ? c.vaultNeedsChipKey : c.vaultBadSignature
      } else {
        const ok = op === 'delete' ? this.#vault.delete(id) : this.#vault.setLogin(id, values)
        this.#vault.recordRemoteOp({ phone: phone.id, op, id, ok, ...(ok ? {} : { reason: 'no-item' }) })
        message = ok ? (op === 'delete' ? c.vaultDeleted : c.vaultSaved) : c.vaultNoItem
      }
    }
    return this.#send2(phone, { kind: 'vault', entries: this.#vault?.phoneEntries() ?? [], message })
  }

  /**
   * `vault-reveal`: show one password ON THE PHONE ONLY (never the AI). Needs both the vault unlocked on the PC
   * (ADR 0011) and a fresh chip-key signature over this exact request (so a phone whose relay key leaked, or an app
   * without a chip key, cannot pull passwords); otherwise no secret is returned — only the list with a note. Every
   * attempt is audit-logged. The secret crosses to the paired phone over e2e, which is NOT the AI boundary.
   */
  async #receiveVaultReveal(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'vault-reveal' }>,
  ): Promise<void> {
    const id = String(msg.id).slice(0, 60)
    const vault = this.#vault
    if (!vault) {
      return this.#send2(phone, { kind: 'vault', entries: [], message: this.#copy.vaultUnavailable })
    }
    const refuse = (reason: string, message: string): Promise<void> => {
      vault.recordRemoteOp({ phone: phone.id, op: 'reveal', id, ok: false, reason })
      return this.#send2(phone, { kind: 'vault', entries: vault.phoneEntries(), message })
    }
    const refusal = await this.#vaultOpRefusal(phone, 'reveal', id, msg)
    if (refusal) {
      return refuse(
        refusal,
        refusal === 'no-chip-key' ? this.#copy.vaultNeedsChipKey : this.#copy.vaultBadSignature,
      )
    }
    if (!vault.isUnlocked()) return refuse('locked', this.#copy.vaultLocked)
    const secret = vault.reveal(id)
    if (!secret) return refuse('no-item', this.#copy.vaultNoItem)
    vault.recordRemoteOp({ phone: phone.id, op: 'reveal', id, ok: true })
    return this.#send2(phone, {
      kind: 'vault-secret',
      id,
      username: secret.username,
      password: secret.password,
    })
  }

  /** `profile-get/set/clear`: the user's "my info". Values are returned masked; nothing here is a password or card. */
  async #receiveProfile(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'profile-get' | 'profile-set' | 'profile-clear' }>,
  ): Promise<void> {
    if (msg.kind === 'profile-clear') {
      this.#profile.clear()
    } else if (msg.kind === 'profile-set') {
      const values = msg.values && typeof msg.values === 'object' ? msg.values : {}
      for (const [k, v] of Object.entries(values).slice(0, 20)) {
        if (typeof v === 'string') this.#profile.set(k.slice(0, 40), v.slice(0, 200))
      }
    }
    const have: Record<string, string> = {}
    for (const [k, v] of this.#profile) have[k] = maskValue(v)
    return this.#send2(phone, { kind: 'profile', have, missing: [], ...this.#settings.profileExtras() })
  }

  // --- cards that ask the person (ADR 0063) -------------------------------------------------------------------------

  /** `card-answer`: the person answered (or closed) a card on the phone; the waiting turn goes on with it. */
  async #receiveCardAnswer(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'card-answer' }>,
  ): Promise<void> {
    const id = String(msg.id).slice(0, 80)
    if (msg.dismiss === true) {
      this.#agentd.dismissAsk(id)
    } else {
      const answers = (Array.isArray(msg.answers) ? msg.answers : []).slice(0, 20).flatMap((a) =>
        a && typeof a.itemId === 'string'
          ? [
              {
                itemId: a.itemId.slice(0, 80),
                ...(typeof a.yes === 'boolean' ? { yes: a.yes } : {}),
                ...(typeof a.choice === 'string' ? { choice: a.choice.slice(0, 500) } : {}),
                ...(typeof a.text === 'string' ? { text: a.text.slice(0, 2_000) } : {}),
              },
            ]
          : [],
      )
      const r = this.#agentd.answer(id, answers)
      if (!r.ok) this.#log(`v1 card answer not taken: ${r.reason}`)
    }
    // The card list follows from onAsksChanged; resend it to this phone so a stale card closes there too.
    return this.#send2(phone, { kind: 'ask-cards', cards: this.#agentd.asks() })
  }

  // --- chip-signed changes: spending cap, a new phone (ADR 0079) ---------------------------------------------------

  /**
   * Check a chip-signed request over `text`: the phone must have a secure-chip key, the signature must be by it (the
   * `pay` key when one is registered, since that one needs the phone lock), at a fresh `at`, and unused. The same rule
   * as the vault operations. Returns undefined when it holds, else the machine reason.
   */
  async #chipRefusal(
    phone: LegacyPhone,
    text: string,
    msg: { at?: unknown; sig?: unknown },
  ): Promise<'no-chip-key' | 'bad-signature' | undefined> {
    const keys = phone.approveKeys
    if (!keys) return 'no-chip-key'
    const at = Number(msg.at)
    const sig = typeof msg.sig === 'string' ? msg.sig : ''
    if (!sig || !Number.isFinite(at) || Math.abs(this.#now() - at) > FRESH_MS) return 'bad-signature'
    for (const [k, t] of this.#usedVaultSigs)
      if (Math.abs(this.#now() - t) > FRESH_MS) this.#usedVaultSigs.delete(k)
    const used = `${phone.id}:${sig}`
    if (this.#usedVaultSigs.has(used)) return 'bad-signature'
    if (!(await verifyP256(keys.pay ?? keys.plain, text, sig))) return 'bad-signature'
    this.#usedVaultSigs.set(used, at)
    return undefined
  }

  /** The spending cap and this period's spend for the `state` message (nothing when no cap is set). */
  #spendingState(): {
    spending?: { cap?: { amountKrw: number; period: 'day' | 'month' }; spentThisPeriod: number }
  } {
    const s = this.#agentd.spending()
    if (!s.cap) return {}
    return {
      spending: {
        cap: { amountKrw: s.cap.amountKrw, period: s.cap.period },
        spentThisPeriod: s.spentThisPeriod,
      },
    }
  }

  /** `spending-cap`: set the full-auto spending cap with the paired phone's chip signature over that exact cap. */
  async #receiveSpendingCap(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'spending-cap' }>,
  ): Promise<void> {
    const c = this.#copy
    const amountKrw = Number(msg.amountKrw)
    const period = msg.period
    const reply = (ok: boolean, message: string) =>
      this.#send2(phone, { kind: 'signed-result', op: 'spending-cap', ok, message })
    if (
      !Number.isInteger(amountKrw) ||
      amountKrw < 0 ||
      amountKrw > CAP_MAX_KRW ||
      (period !== 'day' && period !== 'month')
    )
      return reply(false, c.capInvalid)
    const refusal = await this.#chipRefusal(phone, capSignText({ amountKrw, period }, Number(msg.at)), msg)
    if (refusal) {
      this.#log(`v1 spending-cap refused: ${refusal}`)
      return reply(false, refusal === 'no-chip-key' ? c.needsChipKey : c.badSignature)
    }
    const r = this.#agentd.setSpendingCapVerified({ amountKrw, period })
    if (!r.ok) return reply(false, c.badSignature)
    this.#log(`v1 spending-cap set: ${amountKrw}/${period}`)
    await reply(true, c.capSet(amountKrw.toLocaleString('en-US'), period))
    return this.#broadcastState()
  }

  /** The device-change requests still open (expired ones are dropped as a side effect). */
  #liveDeviceChanges(): DeviceChangeView[] {
    const now = this.#now()
    for (const [id, d] of this.#deviceChanges)
      if (now - d.at > DEVICE_CHANGE_TTL_MS) this.#deviceChanges.delete(id)
    return [...this.#deviceChanges.values()].map((d) => d.view)
  }

  /**
   * A new phone presented a valid pairing secret while another phone holds the payment key. Ask the paired phones
   * that have a chip key whether it may take over. Returns false (plain refusal) when no paired phone could answer.
   */
  #askDeviceChange(env: Envelope, msg: Extract<PhoneToPc, { kind: 'pair' }>): boolean {
    const deciders = [...this.#phones.values()].filter((p) => p.approveKeys)
    if (!deciders.length || typeof env.pub !== 'string') return false
    const now = this.#now()
    const id = `dc${++this.#reqSeq}`
    const name = String(msg.name ?? 'Phone').slice(0, 40)
    const view: DeviceChangeView = {
      id,
      name,
      newKeyHash: createHash('sha256').update(String(msg.signPub)).digest('hex'),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + DEVICE_CHANGE_TTL_MS).toISOString(),
    }
    // One open request per new phone: a second scan replaces the first.
    for (const [k, d] of this.#deviceChanges) if (d.id === env.from) this.#deviceChanges.delete(k)
    this.#deviceChanges.set(id, {
      view,
      id: env.from,
      boxPub: env.pub,
      signPub: String(msg.signPub),
      name,
      at: now,
    })
    this.#log(`v1 device change asked: ${name} (${env.from.slice(0, 8)}…)`)
    for (const p of deciders) void this.#send2(p, { kind: 'device-change-request', request: view })
    this.#wake('device', `device:${id}`, '#t=main', deciders)
    return true
  }

  /**
   * `device-change`: the paired phone's chip-signed answer about a new phone. `approve` moves the device key to the new
   * phone (Agentd.replaceDeviceVerified), unpairs every old phone and finishes the new phone's pairing; `reject` drops
   * the request. The new phone learns nothing until then.
   */
  async #receiveDeviceChange(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'device-change' }>,
  ): Promise<void> {
    const c = this.#copy
    const reply = (ok: boolean, message: string) =>
      this.#send2(phone, { kind: 'signed-result', op: 'device-change', ok, message })
    this.#liveDeviceChanges()
    const pending = this.#deviceChanges.get(String(msg.id))
    if (!pending) return reply(false, c.deviceExpired)
    const decision = msg.decision === 'approve' ? 'approve' : 'reject'
    const refusal = await this.#chipRefusal(
      phone,
      deviceChangeSignText(pending.view.id, pending.view.newKeyHash, decision, Number(msg.at)),
      msg,
    )
    if (refusal) {
      this.#log(`v1 device change refused: ${refusal}`)
      return reply(false, refusal === 'no-chip-key' ? c.needsChipKey : c.badSignature)
    }
    this.#deviceChanges.delete(pending.view.id)
    if (decision === 'reject') {
      this.#log(`v1 device change declined: ${pending.name}`)
      await reply(true, c.deviceKept)
      return this.#broadcastState()
    }
    const r = this.#agentd.replaceDeviceVerified(pending.signPub)
    if (!r.ok) return reply(false, c.badSignature)
    await reply(true, c.deviceMoved(pending.name))
    // The old phones signed with the old key: they are unpaired. The new phone is paired as a fresh v1 phone.
    for (const id of [...this.#phones.keys()]) {
      this.#phones.delete(id)
      this.#keyCache.delete(id)
    }
    const next: LegacyPhone = {
      id: pending.id,
      name: pending.name,
      boxPub: pending.boxPub,
      signPub: pending.signPub,
    }
    this.#phones.set(next.id, next)
    this.#log(`v1 device changed to ${next.name} (${next.id.slice(0, 8)}…)`)
    await this.#send2(next, { kind: 'paired', pcName: this.#settings.pcName })
    return this.#sendState(next)
  }

  // --- store app notifications (ADR 0042/0080) ---------------------------------------------------------------------

  /** `app-push`: save (or, with null, forget) this phone's FCM token and notification key, then resend the state. */
  async #receiveAppPush(phone: LegacyPhone, msg: Extract<PhoneToPc, { kind: 'app-push' }>): Promise<void> {
    if (msg.reg && !validAppPush(msg.reg)) return this.#sendState(phone)
    if (msg.reg) phone.appPush = { token: msg.reg.token, key: msg.reg.key }
    else delete phone.appPush
    this.#store?.savePhone(phone satisfies StoredPhone)
    this.#log(`v1 phone notifications ${phone.appPush ? 'on' : 'off'}: ${phone.name}`)
    return this.#sendState(phone)
  }

  /**
   * Wake the phones that turned notifications on (ADR 0080). The wake-up is one generic line per kind plus where to
   * open, sealed with the phone's own key; nothing about the action itself. `once` dedupes repeats of the same thing.
   * A token FCM no longer knows is forgotten. Never blocks the caller.
   */
  #wake(kind: PushKind, once: string, url: string, to: LegacyPhone[] = [...this.#phones.values()]): void {
    if (this.#pushed.has(once)) return
    this.#pushed.add(once)
    if (this.#pushed.size > 2_000) this.#pushed.clear()
    const { title, body } = this.#copy.push[kind]
    for (const phone of to) {
      const reg = phone.appPush
      if (!reg) continue
      void this.#pushSender(reg, { title, body, tag: kind === 'approval' ? url.slice(3, 40) : kind, url })
        .then((r) => {
          if (r !== 'gone' || phone.appPush !== reg) return
          delete phone.appPush
          this.#store?.savePhone(phone satisfies StoredPhone)
          this.#log(`v1 phone notification address gone: ${phone.name}`)
        })
        .catch(() => {})
    }
  }

  /** The Dool2 panel (ADR 0082): routines, the memory ledger and recent tasks and side-chat turns. */
  #sendPanel(phone: LegacyPhone): Promise<void> {
    return this.#send2(phone, { kind: 'panel', panel: panelView(this.#agentd, this.#side.turns()) })
  }

  // --- broadcasting --------------------------------------------------------------------------------------------------

  /** Push the current state to every paired phone (so open login/info requests and marks show up everywhere). */
  async #broadcastState(): Promise<void> {
    await Promise.all([...this.#phones.values()].map((phone) => this.#sendState(phone)))
  }

  /** Send one message to every paired phone (new approvals, streamed chat, status). No-op when none have paired. */
  async #broadcast(body: PcToPhone): Promise<void> {
    await Promise.all([...this.#phones.values()].map((phone) => this.#send2(phone, body)))
  }

  /** Stream one conversation event to every paired phone under the main thread. */
  async #broadcastStream(event: DaemonStreamEvent): Promise<void> {
    return this.#broadcast({ kind: 'stream', threadId: MAIN_THREAD, event })
  }

  /** Tell every paired phone whether the conversation is answering and what is queued. */
  async #broadcastStatus(): Promise<void> {
    const checking = this.#busy && this.#turn?.checking === true
    return this.#broadcast({
      kind: 'conversation-status',
      busy: this.#busy,
      queued: [...this.#queued],
      ...(checking ? { checking } : {}),
    })
  }

  /**
   * Register this phone's P-256 secure-chip approval keys (ADR 0043), signed with its Ed25519 pairing key
   * (approveKeysSignText). Ported from apps/daemon link.ts: registered once and only a missing pay key may be added
   * later (same plain key), the request must be fresh, and the signature must verify. On success the phone's money
   * approvals must use these chip keys instead of the pairing key.
   */
  async #receiveApproveKeys(
    phone: LegacyPhone,
    msg: Extract<PhoneToPc, { kind: 'approve-keys' }>,
  ): Promise<void> {
    const keys = { plain: String(msg.plain ?? ''), ...(msg.pay ? { pay: String(msg.pay) } : {}) }
    const at = Number(msg.at)
    const fresh = !phone.approveKeys
    const addPay = Boolean(
      phone.approveKeys && !phone.approveKeys.pay && keys.pay && keys.plain === phone.approveKeys.plain,
    )
    if (
      (fresh || addPay) &&
      SPKI_RE.test(keys.plain) &&
      (!keys.pay || SPKI_RE.test(keys.pay)) &&
      Number.isFinite(at) &&
      Math.abs(this.#now() - at) <= FRESH_MS &&
      typeof msg.sig === 'string' &&
      (await verifyText(phone.signPub, approveKeysSignText(keys, at), msg.sig))
    ) {
      phone.approveKeys = keys
      phone.payConfirm = Boolean(keys.pay)
      this.#store?.savePhone(phone satisfies StoredPhone)
      this.#log(`v1 phone approve-keys registered: ${phone.name} (pay=${Boolean(keys.pay)})`)
    }
    return this.#sendState(phone)
  }

  /**
   * A `decide` on an approval. Find the exact view by id, verify the phone's free-text signature with the right key
   * (ported from apps/daemon link.ts `approvalSigned`), and, on an `approve`, resume the real gated action through
   * Agentd.approveVerified(). The chosen payment method/installment/delivery (`choice`) is bound into the signature,
   * so it is verified too; it is recorded and surfaced to the host, but v2's single-action ActionEnvelope cannot yet
   * carry a method/installment/delivery pick (see the PR note).
   */
  async #receiveDecide(phone: LegacyPhone, msg: Extract<PhoneToPc, { kind: 'decide' }>): Promise<void> {
    const view = this.#views.get(msg.id)
    if (!view) {
      return this.#send2(phone, { kind: 'decided', id: msg.id, ok: false, message: 'No such approval' })
    }
    const choice = typeof msg.choice === 'string' && msg.choice ? msg.choice : undefined
    const ok = await this.#approvalSigned(phone, view, msg.decision, choice, msg.sig, msg.key)
    if (!ok) {
      return this.#send2(phone, { kind: 'decided', id: msg.id, ok: false, message: 'Bad signature' })
    }
    if (msg.decision === 'reject') {
      this.#views.delete(msg.id)
      return this.#send2(phone, { kind: 'decided', id: msg.id, ok: true, message: 'Declined' })
    }
    const r = this.#agentd.approveVerified(view.id, this.#now())
    if (!r.ok) {
      return this.#send2(phone, { kind: 'decided', id: msg.id, ok: false, message: r.reason })
    }
    this.#views.delete(msg.id)
    this.#onApproved?.({ hash: view.id, ...(choice ? { choice } : {}) })
    this.#log(`v1 approval verified + resumed: ${view.label}${choice ? ` (choice ${choice})` : ''}`)
    return this.#send2(phone, { kind: 'decided', id: msg.id, ok: true, message: 'Approved' })
  }

  /**
   * Verify the phone's approval signature. Ported verbatim in intent from apps/daemon link.ts `approvalSigned`:
   * - no chip keys registered → the Ed25519 pairing key signs the text (verifyText);
   * - chip keys registered → the P-256 key signs the text (verifyP256, `SHA256withECDSA`). A money `approve` must use
   *   the `pay` key when one exists and payConfirm is on; everything else uses the `plain` key.
   */
  async #approvalSigned(
    phone: LegacyPhone,
    view: ApprovalView,
    decision: 'approve' | 'reject',
    choice: string | undefined,
    sig: string,
    key: 'pay' | 'plain' | undefined,
  ): Promise<boolean> {
    const text = approvalSignText(view, decision, choice)
    const keys = phone.approveKeys
    // A phone without secure-chip keys signs with its software pairing key: enough for other tiers, never to approve
    // a payment (ADR 0043).
    if (!keys)
      return !(decision === 'approve' && view.kind === 'money') && verifyText(phone.signPub, text, sig)
    const needPay =
      decision === 'approve' && view.kind === 'money' && Boolean(keys.pay) && phone.payConfirm !== false
    const spki = key === 'pay' ? keys.pay : key === 'plain' && !needPay ? keys.plain : undefined
    return Boolean(spki) && verifyP256(spki as string, text, sig)
  }

  // --- views + sending -----------------------------------------------------------------------------------------------

  /** Map a v2 ApprovalCard to a v1 ApprovalView, memoized by hash so the daemon and phone hold identical bytes. */
  #viewFor(card: ApprovalCard): ApprovalView {
    const existing = this.#views.get(card.hash)
    if (existing) return existing
    const now = this.#now()
    const recipient = card.envelope.recipient
    // The card's own words (the button or action it names). `reason` is the gate's internal code ("ask:pay"), never shown.
    const summary = card.label
    const warning: ApprovalView['recipientWarning'] =
      card.envelope.recipientFrom === 'page' && recipient
        ? recipientParts(recipient).length > 1
          ? 'several'
          : 'page-only'
        : undefined
    const view: ApprovalView = {
      id: card.hash,
      tabId: -1,
      ref: '',
      role: '',
      label: card.label,
      url: card.envelope.site ?? '',
      kind: tierToKind(card.tier),
      reason: card.reason,
      // A recipient only the page named leads the card's text, so an app that does not read `recipientWarning` still
      // shows the warning (ADR 0060); the 0.3 app draws it from the structured fields and shows `summary`.
      what: warning
        ? `${
            warning === 'several'
              ? this.#copy.severalRecipients(recipient as string)
              : this.#copy.pageOnlyRecipient(recipient as string)
          } ${summary}`
        : summary,
      where: recipient ?? card.envelope.site ?? '',
      ...(recipient ? { recipient } : {}),
      ...(warning ? { recipientWarning: warning, summary } : {}),
      ...(card.amountKrw !== undefined ? { amount: this.#copy.amount(card.amountKrw) } : {}),
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(card.expiresAt).toISOString(),
    }
    this.#views.set(card.hash, view)
    return view
  }

  /** A minimal v1 `state` message: enough for the shipped app to leave "connecting", show pending cards, and sync
   *  its secure-chip keys (its `state` handler calls syncApproveKeys). Chat/thread fields are empty (out of scope). */
  async #sendState(phone: LegacyPhone): Promise<void> {
    // Surface every pending approval as a (memoized) view, so a phone that reconnects sees the current queue.
    const approvals = this.#agentd.pending().map((card) => this.#viewFor(card))
    const logins = [...this.#pendingLogins.values()].map((p) => p.view)
    const infos = [...this.#pendingInfos.values()].map((p) => p.view)
    const state: Extract<PcToPhone, { kind: 'state' }> = {
      kind: 'state',
      pcName: this.#settings.pcName,
      agents: [],
      extension: false,
      threads: this.#side.summaries(),
      approvals,
      ...(logins.length ? { logins } : {}),
      ...(infos.length ? { infos } : {}),
      approveKeys: Boolean(phone.approveKeys),
      appPush: Boolean(phone.appPush),
      level: this.#agentd.level,
      autoApprove: this.#agentd.level !== 'ask',
      payKey: Boolean(phone.approveKeys?.pay),
      payConfirm: Boolean(phone.approveKeys?.pay && phone.payConfirm !== false),
      ...this.#spendingState(),
      ...(this.#agentd.asks().length ? { asks: this.#agentd.asks() } : {}),
      ...(this.#liveDeviceChanges().length ? { deviceChanges: this.#liveDeviceChanges() } : {}),
    }
    return this.#send2(phone, state)
  }

  async #keyFor(id: string, boxPub: string): Promise<LinkKey> {
    const cached = this.#keyCache.get(id)
    if (cached) return cached
    const k = await linkKey(this.#keys.boxPriv, boxPub, [this.#keys.id, id])
    this.#keyCache.set(id, k)
    return k
  }

  #nextSeq(to: string): number {
    const n = (this.#outSeq.get(to) ?? this.#now()) + 1
    this.#outSeq.set(to, n)
    return n
  }

  /**
   * Send one message to a phone, in order: sealing is async, so two sends started back to back could otherwise reach
   * the phone out of order (a stale "busy" after the stop's "idle", or a lower sequence number the phone drops).
   */
  #send2(phone: LegacyPhone, body: PcToPhone): Promise<void> {
    const prev = this.#sendChains.get(phone.id) ?? Promise.resolve()
    const run = prev.then(() => this.#sendNow(phone, body))
    this.#sendChains.set(
      phone.id,
      run.catch(() => {}),
    )
    return run
  }

  async #sendNow(phone: LegacyPhone, body: PcToPhone): Promise<void> {
    const k = await this.#keyFor(phone.id, phone.boxPub)
    const env = await seal(
      k,
      { v: LINK_VERSION, from: this.#keys.id, to: phone.id, kind: body.kind, seq: this.#nextSeq(phone.id) },
      body,
    )
    this.#send(env)
  }
}

/** Map a v2 ActionTier to the v1 ApprovalView.kind the shipped app understands. */
function tierToKind(tier: ActionTier): ApprovalView['kind'] {
  switch (tier) {
    case 'pay':
      return 'money'
    case 'contact':
      return 'contact'
    default:
      return 'irreversible'
  }
}

/** The lower-case host of an http(s) URL (for binding a login to a site), or '' when it is not parseable. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Mask a profile value so the phone can show it without echoing it in full (never a secret, but still the user's). */
function maskValue(v: string): string {
  if (v.length <= 2) return '••'
  if (v.includes('@')) {
    const [name, domain] = v.split('@')
    return `${(name ?? '').slice(0, 1)}***@${domain ?? ''}`
  }
  return `${v.slice(0, 1)}${'•'.repeat(Math.min(6, Math.max(2, v.length - 2)))}${v.slice(-1)}`
}

/** The `code` string a `code`-hand tool call carries (`{ code: '…' }`), or undefined for any other tool. */
function codeOf(args: unknown): string | undefined {
  if (args && typeof args === 'object' && 'code' in args) {
    const c = (args as { code?: unknown }).code
    if (typeof c === 'string') return c
  }
  return undefined
}

/** The person's explicit access-policy choice from a phone login message, when it is a known value. */
function policyOf(v: unknown): { accessPolicy?: 'always' | 'while-unlocked' | 'never' } {
  return v === 'always' || v === 'while-unlocked' || v === 'never' ? { accessPolicy: v } : {}
}
