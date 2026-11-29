// Phone app core: shared state (st), the app root, sending to the PC, the activity trail and the locale text used everywhere
import type {
  ApprovalView,
  AskCardWire,
  ConnectStep,
  DeviceChangeView,
  InfoRequestView,
  LifeState,
  LoginRequestView,
  PanelView,
  PcHealth,
  PcToPhone,
  PhoneToPc,
  StoredMessage,
  TaskView,
  VaultEntry,
} from '@dool2/protocol'
import type { ConnectionItem } from '@dool2/protocol/connect'
import { LINK_VERSION, seal } from '@dool2/protocol/e2e'
import type { LinkClient } from '@dool2/protocol/link'
import type { PayKind, PayMethod } from '@dool2/protocol/pay-methods'
import { lang } from '../lang.js'
import { approvalText } from '../locales/main-b-approval.js'
import { chatText } from '../locales/main-b-chat.js'
import { shellText } from '../locales/main-b-shell.js'
import { mainCCards } from '../locales/main-c-cards.js'
import { mainCFeed } from '../locales/main-c-feed.js'
import { mainCSettings } from '../locales/main-c-settings.js'
import type { Shot } from '../remote.js'
import { type Saved, save } from '../store.js'

export const app = document.getElementById('app') as HTMLElement

/** This app's version (the store versionName), shown in reports */
export const APP_VERSION = '0.3.0'

// ── State ──
/** The chat, the Feed / Ideas / Goals / Library tabs (ADR 0081), connections and settings, all opened from the menu */
export type Tab = 'chat' | 'feed' | 'ideas' | 'goals' | 'library' | 'connect' | 'settings'
export type Screen =
  | { name: 'intro' }
  | { name: 'unsupported' }
  | { name: 'pairing'; code: string; pcName: string; rejected?: boolean }
  | { name: 'app' }
  | { name: 'remote'; tabId: number; connectId?: string }
  /** A separate chat (ADR 0082) */
  | { name: 'side'; id: string }
export type Overlay =
  | { kind: 'drawer' }
  | { kind: 'approval'; id: string }
  /** Sheet for picking the delivery place and payment method on a payment card */
  | { kind: 'pick-ship'; id: string; back?: boolean }
  | { kind: 'pick-pay'; id: string; back?: boolean }
  | { kind: 'login'; id: string }
  /** What the screen asks for during login (verification code and so on) */
  | { kind: 'info'; id: string }
  /** Connect a service: ID and password -> Dool2 logs in for you */
  | { kind: 'connect'; id: string }
  /** A routine's detail (Goals tab) and a library item's detail (Library tab) */
  | { kind: 'goal'; id: string }
  | { kind: 'item'; id: string }
  /** On long-press of a reply: save to library, copy, report */
  | { kind: 'msg'; id: string }
  /** Report an AI answer to the Dool2 team (store AI-content policy) */
  | { kind: 'report-answer'; id: string }
  /** The "how it worked" sheet behind a work line (work-line.ts) */
  | { kind: 'work'; src: import('./work-line.js').SheetSrc }
  /** A card that asks the person (ADR 0063) */
  | { kind: 'ask'; id: string }
  /** A new phone asks to take over (ADR 0079) */
  | { kind: 'device-change'; id: string }
  /** The Dool2 panel: upcoming, memory, done, approvals (ADR 0082) */
  | { kind: 'agent' }
  /** Settings rows (ADR 0083): payment methods, adding one, report a problem, My Doori */
  | { kind: 'pay' }
  | { kind: 'pay-add' }
  | { kind: 'report' }
  | { kind: 'doori' }
  /** Settings > My info: view masked values, edit, delete */
  | { kind: 'profile' }
  /** Settings > Vault: view saved logins (after phone lock check), edit, delete (ADR 0026) */
  | { kind: 'vault' }
  | undefined

export const st: {
  saved?: Saved
  key?: CryptoKey
  client?: LinkClient
  online: boolean
  /** Looking around without a PC (review.ts): a pretend PC in the app answers, nothing is saved */
  demo?: boolean
  /** Connected to the relay but the PC does not answer (the PC is off, or this phone's link was removed on the PC) */
  pcSilent: boolean
  /** How the PC said it is doing last, and when it arrived (phone clock) */
  health?: PcHealth
  healthAt?: number
  screen: Screen
  tab: Tab
  overlay: Overlay
  pc?: Extract<PcToPhone, { kind: 'state' }>
  /** One conversation */
  conv: StoredMessage[]
  convLoaded: boolean
  hasMore: boolean
  busy: boolean
  /** The last answer is a draft being checked before it is final (ADR 0027) */
  checking: boolean
  /** Tasks handed over in the conversation (ADR 0038), by id */
  tasks: Map<string, TaskView>
  /** When the current request started working (the progress card's elapsed time spans check rounds) */
  workFrom?: number
  queued: string[]
  /** Text and actions from the current reply */
  live: string
  steps: string[]
  /** Messages sent but not yet confirmed by the PC (shown on screen right away) */
  /** at: when it was sent (a message the PC has not echoed back after a while did not get there) */
  pending: { id: number; text: string; photo?: string; at: number }[]
  approvals: Map<string, ApprovalView & { shot?: string }>
  decided: Map<string, { ok: boolean; message: string }>
  /** Option picked on an approval card (payment method): approval id -> option id */
  choice: Map<string, string>
  /** Settings > My info (masked values) and the last payment method per site (asked from the PC) */
  profile?: {
    have: Record<string, string>
    missing: string[]
    payChoices: Record<string, string>
    /** My payment methods (undefined on an older PC: hides registration) */
    payMethods?: PayMethod[]
  }
  /** What the add-payment-method sheet is filling in */
  payDraft: { kind?: PayKind; inner: string; issuer: string; nickname: string; last4: string }
  /** New phones waiting for this phone's go-ahead (ADR 0079) */
  deviceChanges: DeviceChangeView[]
  /** Cards waiting for the person's answer (ADR 0063) */
  asks: AskCardWire[]
  /** Settings > Vault list (no passwords) */
  vault?: (VaultEntry & { name?: string })[]
  /** Password shown briefly (cleared after 30 seconds or when the sheet closes) */
  vaultShown?: { id: string; username: string; password: string }
  /** Item being edited */
  vaultEdit?: string
  logins: Map<string, LoginRequestView>
  infos: Map<string, InfoRequestView>
  loginDraft: { id: string; user: string; pw: string; busy?: boolean; error?: string }
  /** Service whose login on our behalf did not finish -> its screen (tab) */
  connectTabs: Map<string, number>
  /** Tab Dool2 is logging in on while connecting, and its screen (shown small and live on the connect card) */
  connectLive: Map<string, { tabId: number; shot?: string }>
  services?: ConnectionItem[]
  /** Connections page: search text, category chip ('all' · 'mine' · a card category) and the open service */
  connectQuery: string
  connectCat: string
  connectDetail?: string
  /** Services the Dool2 daemon is logging in to right now */
  connecting: Set<string>
  /** Steps the daemon reported while connecting (service id -> steps) */
  connectSteps: Map<string, ConnectStep[]>
  /** Why a connection did not finish (the card stays as "finish it yourself" or "enter again") */
  /** Connections whose look ended in "the ID and password are needed": the card opens the entry directly */
  needCreds: Set<string>
  connectFails: Map<
    string,
    {
      /** other-account: the browser is signed in to another account (shown like an unknown failure: its message says what to do) */
      reason: 'human' | 'wrong' | 'unknown' | 'other-account'
      message: string
      tabId?: number
      agent?: boolean
      at?: number
    }
  >
  /** Working screen: live view of the tab shown in the chat while Dool2 works on the web */
  work: { tabId?: number; web: boolean; shot?: string; url?: string }
  opening?: string
  /** Feed, Ideas, Goals and Library (from the PC's life record, ADR 0081) */
  life?: LifeState
  /** Ideas tab: the chosen category ('all' = everything) and the search text */
  ideaCat: string
  ideaQuery: string
  /** Idea to send right after connecting (when an idea for an unconnected service was tapped) */
  afterConnect?: { id: string; text: string; at: number }
  librarySeg: 'made' | 'media'
  draft: string
  /** A photo picked for the next message (JPEG base64, ≤ 300 KB, ADR 0084) */
  attach?: string
  toast?: string
  screenShot?: Shot
  /** The separate chat open now (ADR 0082) */
  side?: {
    id: string
    title: string
    messages: StoredMessage[]
    live: string
    steps: string[]
    busy: boolean
    draft: string
  }
  /** The drawer shows every separate chat, not only the latest few */
  sideAll?: boolean
  /** A new separate chat was asked for: open it when the PC answers */
  sideWanted?: boolean
  /** The Dool2 panel's lists, as the PC last sent them */
  panel?: PanelView
  agentSeg: 'upcoming' | 'memory' | 'activity' | 'approvals'
} = {
  agentSeg: 'upcoming',
  online: false,
  pcSilent: false,
  screen: { name: 'intro' },
  tab: 'chat',
  connectQuery: '',
  connectCat: 'all',
  overlay: undefined,
  conv: [],
  convLoaded: false,
  hasMore: false,
  busy: false,
  checking: false,
  tasks: new Map(),
  queued: [],
  live: '',
  steps: [],
  pending: [],
  approvals: new Map(),
  decided: new Map(),
  choice: new Map(),
  payDraft: { inner: '', issuer: '', nickname: '', last4: '' },
  deviceChanges: [],
  asks: [],
  logins: new Map(),
  infos: new Map(),
  loginDraft: { id: '', user: '', pw: '' },
  connectTabs: new Map(),
  connectLive: new Map(),
  connecting: new Set(),
  connectSteps: new Map(),
  needCreds: new Set(),
  connectFails: new Map(),
  work: { web: false },
  ideaCat: 'all',
  ideaQuery: '',
  librarySeg: 'made',
  draft: '',
}
export const coreVars = { pendingSeq: 0 }

// ── Connection ──

// Sending is queued in a single line. If another message slips in while the sequence number is raised and we wait for saving and encryption, it
// would go out with the same number or in the wrong order, and the PC would take the later one for a resend and drop it
let sending = Promise.resolve()
/** The pretend PC of the demo (review.ts) takes what the screens send */
export const demoHook: { send?: (body: PhoneToPc) => void } = {}

/**
 * What the v2 PC serves for a paired phone (apps/agentd legacy-phone.ts REMOTE_OPERATIONS). The PC drops anything else,
 * so the app never sends it: a screen that needed another kind is not in this app.
 */
export const PC_OPERATIONS: ReadonlySet<string> = new Set([
  'hello',
  'ping',
  'approve-keys',
  'decide',
  'conversation',
  'ask',
  'cancel',
  'conversation-cancel',
  'conversation-unqueue',
  'conversation-accept',
  'conversation-continue',
  'use-agent',
  'card-answer',
  'connections',
  'connect',
  'connect-login',
  'connect-social',
  'login',
  'signup',
  'forgot',
  'info-answer',
  'vault-get',
  'vault-set',
  'vault-delete',
  'vault-reveal',
  'profile-get',
  'profile-set',
  'profile-clear',
  'screen',
  'remote',
  'form',
  'form-fill',
  'spending-cap',
  'device-change',
  'app-push',
  // Separate chats and the Dool2 panel (ADR 0082)
  'thread',
  'side-new',
  'side-delete',
  'task',
  'panel',
  'memory-remove',
  'level',
  'pay-methods-set',
  'pay-choice-forget',
  'reset',
  'rename-pc',
  'report',
  // The Feed / Ideas / Goals / Library tabs and saving their files (ADR 0081)
  'life',
  'life-page',
  'life-item',
  'life-action',
  'file-chunk',
])

/** The first message once the relay is ready (and again after every turn): the PC answers with its state */
export function hello() {
  void send({ kind: 'hello' })
}

export function send(body: PhoneToPc): Promise<void> {
  if (body.kind !== 'pair' && !PC_OPERATIONS.has(body.kind)) {
    mark(`not sent ${body.kind}`)
    return Promise.resolve()
  }
  if (st.demo) {
    demoHook.send?.(body)
    return Promise.resolve()
  }
  if (!QUIET_SEND.has(body.kind)) mark(`sent ${body.kind}${'action' in body ? `:${body.action}` : ''}`)
  sending = sending.then(() => sendNow(body)).catch(() => {})
  return sending
}

// ── What just happened in the app (for reporting a problem) ──
// Only the kind and time of taps and received signals are kept in phone memory, up to 300 lines. Chat content and entered values are not stored.
// Sent to the PC only when [Report a problem] is tapped, and kept in the PC's activity log for a few days
export const trail: { at: number; what: string }[] = []
export function mark(what: string) {
  trail.push({ at: Date.now(), what: what.slice(0, 160) })
  if (trail.length > 300) trail.splice(0, trail.length - 300)
}
/** Signals that come too often to log */
const QUIET_SEND = new Set<string>(['screen', 'ping', 'remote', 'report', 'thumb'])

async function sendNow(body: PhoneToPc) {
  const s = st.saved
  if (!s || !st.key || !st.client) return
  const seq = ++s.seq
  await save(s)
  st.client.send(
    await seal(st.key, { v: LINK_VERSION, from: s.keys.id, to: s.pcId, kind: body.kind, seq }, body),
  )
}

export const tShell = shellText(lang)
export const tChat = chatText(lang)
/** Answers whose folded earlier answers the user opened */
export const openEarlier = new Set<string>()
export const tAppr = approvalText(lang)
export const mCards = mainCCards(lang)
export const mSet = mainCSettings(lang)
export const mFeed = mainCFeed(lang)
