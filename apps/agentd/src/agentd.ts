// Agentd: the v2 runnable daemon service. It composes, behind one `send()`:
//
//   brain (@dool2/brains, DI)  ->  engine turn loop (@dool2/engine runTurn)  ->  code hand (@dool2/sandbox)
//        -> host bridges: page (@dool2/page-bridge over @dool2/browser), vault (masked), pc/fs
//        -> autonomy gate (@dool2/core decide, run inside the engine for every acting call)
//        -> phone-signed approvals (@dool2/approvals) for the actions the gate says must be signed.
//
// The engine already runs the gate for each acting bridge call and hands back, per turn, the transcript, the gate
// decisions, the notices (for `notify`), and the actions that did not run (`approvalNeeded`/`blocked`). Agentd's extra
// job over the engine is the approvals lifecycle the engine deliberately leaves out: it turns each `approvalNeeded`
// into a real, signable ActionEnvelope (@dool2/approvals), mints a PendingApproval with a hash + expiry, and exposes
// approve(hash, signature) so the phone's secure-chip signature can be verified and consumed.
//
// Secrets never pass through here: the vault bridge exposes only masked summaries, and envelopes carry only the
// public facts of an action (tier, label, amount). Nothing in an event or an envelope is a password/card/PIN.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type ActionEnvelope,
  ApprovalStore,
  type CapUpdateEnvelope,
  type ConsentEnvelope,
  type ConsumeFailure,
  DEFAULT_TTL_MS,
  ed25519PemFromRawPublicKey,
  envelopeHash,
  type PendingApproval,
  pendingApproval,
  verifyCapUpdate,
  verifyConsent,
} from '@dool2/approvals'
import type { Brain } from '@dool2/brains'
import {
  type ActionTier,
  type AskAnswer,
  type AskCard,
  type AutonomyLevel,
  type BrainMetric,
  cleanAnswers,
  type MessageImage,
  type SpendingCap,
} from '@dool2/core'
import {
  type ActionClassifier,
  type ApprovalOutcome,
  assembleSystemPrompt,
  CacheTracker,
  checkMemoryWrite,
  createSideJobs,
  defaultClassify,
  formatSubResult,
  type GateDecisionLog,
  InMemoryMemoryStore,
  type MemoryEntry,
  type MemoryRetriever,
  type MemoryStore,
  type MemoryWrite,
  type Message,
  type ProgressPhase,
  type RecipeEvent,
  type RefinedAction,
  RunController,
  runTurn,
  type StatusItem,
  subAgentBrief,
  type TabRequest,
  type TaskKind,
  type TaskSpec,
  type TaskTab,
  type TranscriptItem,
  type TurnResult,
} from '@dool2/engine'
import { clampAutonomy, type OrgPolicy } from '@dool2/org'
import type { HostBridges } from '@dool2/sandbox'
import type { CoverageStats } from '@dool2/skill-learn'
import {
  DEVICE_CHANGE_MAX_AGE_MS,
  type DeviceChangeProof,
  deviceKeyHash,
  verifyDeviceChange,
} from './device-change.js'
import {
  type AuditEntry,
  checkRecoveryCode,
  type ForgetResult,
  hashRecoveryCode,
  type LocalPresence,
  newRecoveryCode,
  RECOVERY_LOCK_MS,
  RECOVERY_MAX_FAILURES,
} from './forget-phone.js'
import { HandoffController, type HandoffEnd, type HandoffWhy } from './handoff.js'
import type { LearnController, LocalDraft } from './learn.js'
import { MerchantMemory, normalizeMerchant } from './merchants.js'
import type { RecipeBook } from './recipes.js'
import { makeRoutinesBridge, type ProactiveRunner } from './routines.js'
import { currentSkills, type SkillProvider } from './skills.js'
import { effectiveCapKrw, SpendLedger } from './spending.js'

/** One thing that happened during a turn, as streamed to a client (HTTP) or printed (CLI). */
export type AgentdEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; name: string; id: string; args: unknown }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean }
  | { type: 'notice'; text: string }
  /** A message the person sent while the turn ran, injected into it mid-turn (ADR 0049). */
  | { type: 'steer'; text: string }
  /** One brain request's token usage and prompt-cache hit rate / miss cause, for the activity log (ADR 0050). */
  | {
      type: 'usage'
      round: number
      cacheHitRate: number
      missCause?: string
      input?: number
      output?: number
      cacheRead?: number
      cacheWrite?: number
    }
  /** The working context was compacted before a round (ADR 0050). */
  | { type: 'compaction'; mode: string; beforeTokens: number; afterTokens: number; folded: number }
  /**
   * What Dool2 is doing now, for one status line the client updates in place (ADR 0053): thinking, checking (the
   * finish check is judging), continuing (it found something left), compacting. The client words it.
   */
  | { type: 'status'; phase: ProgressPhase }
  /** The task contract the small model made from the request (ADR 0052). */
  | { type: 'contract'; goal: string; doneWhen: string[]; needsPerson: string[]; risky: boolean }
  /** A finish-check verdict (ADR 0052). `continue` means Dool2 found something left and keeps working. */
  | {
      type: 'finish_check'
      outcome: string
      reason?: string
      missing: string[]
      unsourced: string[]
      continues: number
    }
  /** A latency the brain measured (ADR 0054): program ready, model request, first token. For the eval loop and logs. */
  | { type: 'metric'; name: BrainMetric['name']; ms: number; mode: BrainMetric['mode']; warm?: boolean }
  | {
      type: 'gate'
      label: string
      tier: GateDecisionLog['tier']
      decision: GateDecisionLog['decision']
      reason: string
      allowed: boolean
      amountKrw?: number
    }
  | { type: 'approvalNeeded'; card: ApprovalCard }
  | { type: 'blocked'; label: string; tier: ApprovalOutcome['tier']; reason: string }
  | {
      /**
       * A review-pending site-skill draft was produced from this turn (learn-by-watching, ADR 0046). The desktop shows
       * a "new site-skill draft is ready" banner (copy lives in @dool2/i18n) and offers a review. Never auto-published;
       * it stays local until a maintainer signs it into a pack.
       */
      type: 'draft'
      id: string
      host: string
      needsReview: true
      /** Whether this folded into an existing draft for the host (true) or started a new one (false). */
      merged: boolean
      /** The library KPIs after this draft, for the dashboard. */
      coverage: CoverageStats
    }
  /**
   * Recipes (ADR 0055): the steps of a request that got done were kept as a user-local skill function (`saved`).
   */
  | { type: 'recipe'; event: 'saved'; id: string; updated: boolean; steps: number; params: string[] }
  /** A recipe was offered on the message, or its replay ran every step (hit, with time saved) or stopped (miss). */
  | ({ type: 'recipe' } & RecipeEvent)
  /** A recipe that stopped more often than it worked was forgotten. */
  | { type: 'recipe'; event: 'forgot'; id: string }
  /**
   * A tab was handed to the person for a step only they may do (ADR 0056), or came back. `start`: the screens show a
   * hand-off card that opens the tab's live view; `end`: Done was pressed (or the turn stopped) and the turn goes on.
   */
  | {
      type: 'handoff'
      state: 'start' | 'end'
      id: string
      tabId: number
      reason: string
      why: HandoffWhy
      outcome?: HandoffEnd['outcome']
    }
  /**
   * A sub-agent started or ended (ADR 0062). `background` tasks run as their own task session; their end arrives
   * through `onBackground` with the summary, and the summary also rides into the next turn as an agent report.
   */
  | {
      type: 'task'
      id: string
      kind: TaskKind
      phase: 'start' | 'end' | 'background'
      goal: string
      stop?: 'done' | 'error' | 'aborted'
      summary?: string
    }
  /**
   * A card for the person (ADR 0063): scope permissions, drafts to confirm, questions with options — answered together
   * with answer(card.id, answers) (desktop, HTTP POST /answer, or the phone over the relay). The turn waits for it.
   */
  | { type: 'ask'; card: AskCard }
  /** The person answered a card; the turn goes on. */
  | { type: 'answer'; cardId: string; answers: AskAnswer[] }
  /** Lines of what Dool2 knows that were put in front of the request (ADR 0061), by id. */
  | { type: 'memory'; ids: string[] }
  | { type: 'turn_end'; stop: TurnResult['stop'] }

/** What the phone needs to sign an action: the exact envelope and its hash, plus the facts to show the user. */
export interface ApprovalCard {
  /** sha256 hex of the canonical envelope — the value the phone signs and the key approve() looks it up by. */
  hash: string
  envelope: ActionEnvelope
  label: string
  tier: ApprovalOutcome['tier']
  reason: string
  amountKrw?: number
  /** Unix ms after which the approval is dead and must be re-requested. */
  expiresAt: number
}

/** The result of one turn: the clean transcript, the gate log, notices, and any approval cards the phone must sign. */
export interface SendResult {
  system: string
  /** The matched skills' note that rode with the message (ADR 0059), if any skill matched. */
  skillNote?: string
  transcript: TranscriptItem[]
  gateDecisions: GateDecisionLog[]
  notices: string[]
  /** Actions that paused for a phone signature. Each is registered; call approve(hash, signature) to clear it. */
  approvalsNeeded: ApprovalCard[]
  /** Actions refused over a hard cap. */
  blocked: { label: string; tier: ApprovalOutcome['tier']; reason: string }[]
  stop: TurnResult['stop']
}

export interface SendOptions {
  /** The URL of the active tab, if any, handed to the engine so skills can match and the gate can read the page. */
  url?: string
  /**
   * The prior conversation (oldest first), so a turn in a running chat carries what was already said and Dool2 does
   * not forget the back-and-forth. Only the visible chat text — user and assistant turns — never tool JSON, internal
   * events, or secrets. Passed straight to the engine, which puts it before the new message. Omitted => a stateless
   * single-message turn, as before. The phone chat (legacy-phone.ts) supplies this from its running conversation.
   */
  history?: { role: 'user' | 'assistant'; content: string }[]
  /**
   * Run this one turn at a STRICTER level than the session's (e.g. `ask` while the session is at `auto`). It can only
   * lower: a level above the session level is clamped down to it, so a client cannot reach `auto`/`full` for a turn
   * without going through setLevel() and, for full-auto, its phone-signed consent (ADR 0047).
   */
  level?: AutonomyLevel
  /**
   * Resume after a phone signature (ADR 0047): the envelope hashes already approved via approve(). Each one lets the
   * engine run exactly that `sign` action instead of pausing again. A hash the daemon has not actually recorded as
   * approved is ignored, so a client cannot fake an approval by passing a hash here. Hashes that run are dropped from
   * the approved set afterwards (single-use across the session).
   */
  approved?: string[]
  /**
   * Pictures the person attached to the message (a photo from the phone, ADR 0084): base64 JPEG/PNG/WebP, already
   * checked for type and size by the caller. Untrusted content, like a page.
   */
  images?: MessageImage[]
  /** Called for each event as the turn is replayed, so the HTTP layer can stream and the CLI can print live. */
  onEvent?: (event: AgentdEvent) => void
  /**
   * A hidden session (the proactive check and routines, ADR 0069): the turn runs apart from the conversation — it is
   * not the turn steer()/abort() reach, it does not take the background-task reports meant for the next conversation
   * turn, and it is neither recorded for learning nor kept as a recipe. The gate and approvals are the same.
   */
  hidden?: boolean
  /** Stop this turn (a side chat's own stop, ADR 0082). The big stop still reaches it as a hidden run. */
  signal?: AbortSignal
  /** Run this turn in a tab of its own (a side chat, from openSideTab) instead of the session's bridges. */
  tab?: TaskTab
}

export interface AgentdOptions {
  /** The AI runner for this session (mock/scripted in tests; a real adapter later). Dependency-injected. */
  brain: Brain
  /** The host bridges the code hand drives (see buildHostBridges). */
  bridges: HostBridges
  /** The autonomy level the user chose. Default 'ask'. */
  level?: AutonomyLevel
  /**
   * Skills available to auto-inject by tab URL + message keywords: a fixed list, or a live library (skills.ts
   * openSkillLibrary) the daemon re-reads at the start of every turn, so a pack install or an approved draft applies
   * from the next turn.
   */
  skills?: SkillProvider
  /**
   * Where an approved learn-by-watching draft is written as a user-local skill (`<dir>/<id>/SKILL.md`), and the
   * library to reload afterwards. Omitted -> approveDraft() reports `not-configured`.
   */
  localSkills?: { dir: string; library?: { reload(): number } }
  /**
   * How an acting call is refined for the gate. The default (engine's defaultClassify) reads the latest page snapshot;
   * the daemon injects a richer one that also knows merchant history and the onboarding spending cap (for full-auto).
   */
  classify?: ActionClassifier
  /** The phone's device public key (SPKI Ed25519 PEM), registered at pairing, used to verify approvals. */
  devicePublicKeyPem?: string
  /** Called with the new device key whenever pairing sets or replaces it, so the host can save it (store.ts). */
  onDeviceKey?: (publicKeyPem: string) => void
  /** Time-to-live for a pending approval. Defaults to @dool2/approvals DEFAULT_TTL_MS. */
  approvalTtlMs?: number
  /**
   * Learn-by-watching (ADR 0046): records each turn's internal API calls + UI steps + login fields and folds them
   * into a review-pending local site-skill draft. Omitted (or a controller with recording off) -> no drafting.
   */
  learn?: LearnController
  /**
   * The onboarding-set spending cap (ADR 0047). A cap must exist before full-auto can be enabled; without one,
   * setLevel('full') refuses. Change it later with setSpendingCap (onboarding) or updateSpendingCap (phone-signed).
   */
  spendingCap?: SpendingCap
  /**
   * The org policy (@dool2/org), MDM-delivered. It clamps the autonomy level (an org capped at `auto` makes full-auto
   * unreachable even with consent) and contributes a spending ceiling composed as min(userCap, orgCap).
   */
  orgPolicy?: OrgPolicy
  /** Preloaded merchant memory (merchants paid before). Defaults to empty; the daemon grows it as pays run. */
  merchants?: MerchantMemory
  /**
   * The small tool-less reviewer (ADR 0030/0047). At full-auto, an "unrelated" verdict on an auto-run action becomes
   * a notification (recorded + surfaced), not a block. Omitted -> nothing is flagged. ask/auto keep card/block.
   */
  reviewer?: Reviewer
  /** Clock seam (unix ms), for the spend-period window and consent expiry. Defaults to Date.now. */
  now?: () => number
  /** Max age in ms a signed full-auto consent stays valid when verified. Omit for no expiry. */
  consentMaxAgeMs?: number
  /** The model the person chose for the brain, if any (model profile, side-job routing; ADR 0051). */
  model?: string
  /**
   * The task contract + finish check (ADR 0052), on the brain's small model. Off by default so scripted/demo brains
   * are not asked side jobs; the daemon entry turns it on for a real brain.
   */
  finishCheck?: boolean | (() => boolean)
  /**
   * Recipes (ADR 0055): after a turn whose finish check passed, keep the code steps that did the work as a user-local
   * skill function. Omitted -> nothing is captured.
   */
  recipes?: RecipeBook
  /**
   * Hand-offs of a tab to the person (ADR 0056). The host attaches the live browser to it for the screencast and the
   * person's input; omitted -> one without a browser (the tab is still gated, there is just nothing to show).
   */
  handoff?: HandoffController
  /**
   * What Dool2 knows (ADR 0061): the ledger (the daemon store's SQLite table in the app; in memory by default). The
   * relevant lines ride in front of each request and the `memory` tool reads/writes it; memory()/forget()/remember()
   * are the same ledger for the memory screen.
   */
  memory?: MemoryStore
  /** Replaces the local keyword ranking (an embedding engine). */
  memoryRetriever?: MemoryRetriever
  /** A hidden tab of its own for each sub-agent (ADR 0062). Omitted → sub-agents share the session's bridges. */
  openTab?: (req: TabRequest) => Promise<TaskTab>
  /** The brain a sub-agent runs on (a resident brain should hand out a fresh one). Omitted → the session's brain. */
  subBrain?: (kind: TaskKind) => Brain
  /** Events of background task sessions, which outlive the turn that started them (ADR 0062). */
  onBackground?: (event: AgentdEvent) => void
  /**
   * Lost-phone recovery (ADR 0065). The salted hash of the recovery code shown at first pairing (from the store), and
   * where to save a new one / clear the device key / write audit entries. Omitted -> in memory only.
   */
  recoveryCodeHash?: string
  onRecoveryCodeHash?: (hash: string | undefined) => void
  onDeviceForgotten?: () => void
  audit?: (entry: AuditEntry) => void
  /** How long a card waits for the person before it closes (ADR 0063). Default 15 minutes. */
  askTimeoutMs?: number
}

/** Default life of a card to the person: long enough to pick up the phone, short enough not to hang a turn. */
export const DEFAULT_ASK_TIMEOUT_MS = 15 * 60_000

/** A background task session (ADR 0062), as the task list shows it. */
export interface BackgroundTask {
  id: string
  kind: TaskKind
  goal: string
  status: 'running' | 'done' | 'error' | 'aborted'
  startedAt: number
  endedAt?: number
  /** The report it ended with (tagged as from another agent). */
  summary?: string
}

/** The phone-signed one-time consent that unlocks full-auto: the exact envelope the phone signed plus its signature. */
export interface FullAutoConsent {
  envelope: ConsentEnvelope
  signature: string
}

/** A phone-signed change to the spending cap: the signed cap-update envelope plus its signature. */
export interface SignedCapUpdate {
  envelope: CapUpdateEnvelope
  signature: string
}

/** The outcome of setLevel(): ok (and now at `level`), or a machine reason the change was refused (level unchanged). */
export type SetLevelResult =
  | { ok: true; level: AutonomyLevel }
  | {
      ok: false
      reason: 'org-forbids-full' | 'consent-required' | 'consent-invalid' | 'no-device-key' | 'no-cap'
      level: AutonomyLevel
    }

/** The outcome of updateSpendingCap(): ok (and now at `cap`), or a machine reason the phone-signed change was refused. */
export type CapUpdateResult =
  | { ok: true; cap: SpendingCap }
  | { ok: false; reason: 'no-device-key' | 'bad-signature' | 'expired' | 'replayed' }

/**
 * The outcome of setSpendingCap() (the unsigned path): ok, or refused because the change raises the cap after a phone
 * has paired — that needs a phone-signed update (updateSpendingCap).
 */
export type SetCapResult = { ok: true; cap: SpendingCap } | { ok: false; reason: 'signature-required' }

/**
 * The outcome of registerDevice(): ok, or refused. Once a phone is paired, a different key needs a proof signed by
 * the paired key (`proof-required` without one, `bad-proof` when it does not verify, is stale, or was used before).
 */
export type RegisterDeviceResult =
  | { ok: true; replaced: boolean }
  | { ok: false; reason: 'proof-required' | 'bad-proof' | 'invalid-key' }

/** How long a phone-signed cap update stays usable. */
const CAP_UPDATE_MAX_AGE_MS = 10 * 60_000

/** What the tool-less reviewer is shown: the user's request and the normalized facts of one acting call. */
export interface ReviewInput {
  message: string
  label: string
  tier: ActionTier
}

/** The reviewer's verdict: whether the action matches what the user asked, and (when not) a short reason. */
export interface ReviewVerdict {
  related: boolean
  reason?: string
}

/** The small tool-less reviewer. Pure and quick; it sees only the request and the action's public facts. */
export type Reviewer = (input: ReviewInput) => ReviewVerdict

/** The outcome of approveDraft(): the skill it became, or why nothing was written. */
export type ApproveDraftResult =
  | { ok: true; skillId: string; path: string; loaded?: number }
  | { ok: false; reason: 'not-configured' | 'unknown-draft' | 'bad-id' }

/** The files a skill folder may hold next to SKILL.md (ADR 0048). */
const DRAFT_FILE = /^(?:functions\/[A-Za-z0-9_-]+\.js|data\.json|risk\.json|block\.json)$/

/** A skill id is a folder name: lowercase letters, digits and dashes. */
const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
/**
 * What the big stop stopped (ADR 0064), for the screens to say: the running turn (and its sub-agents), the approval
 * cards that were waiting, the tabs handed to the person, the sign-in / info sheets waiting on the phone, and the
 * background tasks. Counts of 0 mean there was nothing of that kind.
 */
export interface StopSummary {
  turn: boolean
  approvals: number
  handoffs: number
  requests: number
  tasks: number
}

/** A part of the daemon that stops its own work on the big stop and says how much it stopped. */
export type Stopper = () => Partial<Pick<StopSummary, 'turn' | 'requests' | 'tasks'>> | undefined

/** The outcome of approve(): ok (and now consumed + recorded), or a machine reason it was rejected. */
export type ApproveResult =
  | { ok: true; envelope: ActionEnvelope }
  | { ok: false; reason: 'unknown-hash' | 'no-device-key' | 'mismatch' | ConsumeFailure['reason'] }

/**
 * The daemon service. One instance holds a session: the autonomy level, the brain, the host bridges, the device key,
 * and the pending/approved approval state. Construct it, call send() for a turn, approve() to clear a signed action.
 */
export class Agentd {
  #level: AutonomyLevel
  readonly #brain: Brain
  readonly #bridges: HostBridges
  #routines: ProactiveRunner | undefined
  readonly #skills: SkillProvider | undefined
  readonly #localSkills: AgentdOptions['localSkills']
  readonly #classify: ActionClassifier | undefined
  #devicePublicKeyPem: string | undefined
  readonly #approvalTtlMs: number | undefined
  readonly #onDeviceKey: ((publicKeyPem: string) => void) | undefined
  readonly #learn: LearnController | undefined
  readonly #orgPolicy: OrgPolicy
  readonly #merchants: MerchantMemory
  readonly #reviewer: Reviewer | undefined
  readonly #now: () => number
  readonly #consentMaxAgeMs: number | undefined
  /** The spend ledger, present exactly when a spending cap is set. No ledger -> full-auto is unreachable. */
  #ledger: SpendLedger | undefined
  /** The stored, verified full-auto consent. Present only while full-auto is active via a phone signature. */
  #consent: FullAutoConsent | undefined
  /** Nonces of phone-signed settings changes (cap updates, device changes) already applied, so none replays. */
  readonly #usedNonces = new Set<string>()

  readonly #store: ApprovalStore
  /** hash -> the pending approval awaiting a phone signature. Cleared on approve or when a new turn supersedes it. */
  readonly #pending = new Map<string, PendingApproval>()
  /**
   * hash -> the envelope the phone signed and the daemon consumed. The resume seam: a future send() consults this so
   * the pre-approved action is cleared through the gate instead of pausing again (see approve() for the full note).
   */
  readonly #approved = new Map<string, { envelope: ActionEnvelope; approvedAt: number }>()
  /** The handle on the turn running now, if any (ADR 0049): steer/followUp/abort reach it. */
  #run: RunController | undefined
  /** Prompt-cache accounting across this session's turns, so a cold cache is told apart from a broken prefix. */
  readonly #cache = new CacheTracker()
  /** Short side jobs (compaction summary, finish-check judge) on the brain's small model (ADR 0051). */
  readonly #sideJobs: ReturnType<typeof createSideJobs>
  readonly #finishCheck: () => boolean
  readonly #model: string | undefined
  readonly #recipes: RecipeBook | undefined
  readonly #handoff: HandoffController
  readonly #memory: MemoryStore
  readonly #memoryRetriever: MemoryRetriever | undefined
  readonly #openTab: AgentdOptions['openTab']
  readonly #subBrain: AgentdOptions['subBrain']
  readonly #onBackground: (event: AgentdEvent) => void
  /** Background task sessions (ADR 0062) and their controllers. */
  readonly #tasks = new Map<string, BackgroundTask & { controller: RunController; done: Promise<void> }>()
  /** Reports of finished background tasks, put in front of the next request. */
  readonly #reports: string[] = []
  #taskSeq = 0
  /**
   * The skill note each message carried (message text -> note), so the history of a later turn puts every note back
   * after the message it rode with (ADR 0059). The brain then sees the same request start every turn, and the same
   * note is not sent twice in a row.
   */
  readonly #skillNotes = new Map<string, string>()
  readonly #stoppers = new Set<Stopper>()
  /** Hidden sessions running now (the proactive check and routines, ADR 0069); the big stop stops them too. */
  readonly #hiddenRuns = new Set<RunController>()
  #recoveryHash: string | undefined
  /** The recovery code minted at first pairing, held until the desktop has shown it and the person said it is kept. */
  #recoveryCode: string | undefined
  #recoveryFailures = 0
  #recoveryLockedUntil = 0
  readonly #onRecoveryCodeHash: ((hash: string | undefined) => void) | undefined
  readonly #onDeviceForgotten: (() => void) | undefined
  readonly #audit: ((entry: AuditEntry) => void) | undefined
  readonly #forgetListeners = new Set<() => void>()
  readonly #stopListeners = new Set<(summary: StopSummary) => void>()
  /** Cards waiting for the person (ADR 0063). */
  readonly #asks = new Map<string, { card: AskCard; resolve: (a: AskAnswer[] | undefined) => void }>()
  /** Who hears when a card opens or closes (the phone links push the open list to the installed app). */
  readonly #askListeners = new Set<() => void>()
  readonly #askTimeoutMs: number

  constructor(opts: AgentdOptions) {
    this.#askTimeoutMs = opts.askTimeoutMs ?? DEFAULT_ASK_TIMEOUT_MS
    this.#recipes = opts.recipes
    this.#openTab = opts.openTab
    this.#subBrain = opts.subBrain
    this.#onBackground = opts.onBackground ?? (() => {})
    this.#memory = opts.memory ?? new InMemoryMemoryStore()
    this.#memoryRetriever = opts.memoryRetriever
    this.#brain = opts.brain
    this.#sideJobs = createSideJobs(opts.brain, opts.model !== undefined ? { model: opts.model } : {})
    const fc = opts.finishCheck
    this.#finishCheck = typeof fc === 'function' ? fc : () => fc === true
    this.#model = opts.model
    this.#recoveryHash = opts.recoveryCodeHash
    this.#onRecoveryCodeHash = opts.onRecoveryCodeHash
    this.#onDeviceForgotten = opts.onDeviceForgotten
    this.#audit = opts.audit
    this.#handoff = opts.handoff ?? new HandoffController()
    // Dool2's acting calls on a tab the person holds fail with a clear result instead of running (ADR 0056).
    // The `routines` hand (ADR 0074) reads the daemon's routines once they run (useRoutines), the screen's API.
    this.#bridges = this.#handoff.guardBridges({
      ...opts.bridges,
      routines: opts.bridges.routines ?? makeRoutinesBridge(() => this.#routines),
    })
    this.#level = opts.level ?? 'ask'
    this.#skills = opts.skills
    this.#localSkills = opts.localSkills
    this.#classify = opts.classify
    this.#devicePublicKeyPem = opts.devicePublicKeyPem
    this.#approvalTtlMs = opts.approvalTtlMs
    this.#onDeviceKey = opts.onDeviceKey
    this.#learn = opts.learn
    this.#orgPolicy = opts.orgPolicy ?? {}
    this.#merchants = opts.merchants ?? new MerchantMemory()
    this.#reviewer = opts.reviewer
    this.#now = opts.now ?? Date.now
    this.#consentMaxAgeMs = opts.consentMaxAgeMs
    this.#ledger = opts.spendingCap ? new SpendLedger(opts.spendingCap, this.#now()) : undefined
    // Clamp the initial level to the org maximum, so a `full` start under an `auto` org never bypasses the clamp.
    this.#level = this.#clampToOrg(opts.level ?? 'ask')
    // ApprovalStore's ttl defaults when the argument is undefined, so passing it straight through is fine.
    this.#store = new ApprovalStore(opts.approvalTtlMs)
  }

  get level(): AutonomyLevel {
    return this.#level
  }

  /** The tab hand-offs (ADR 0056): the phone links and the desktop show, watch, drive and finish them through this. */
  get handoff(): HandoffController {
    return this.#handoff
  }

  /** Whether full-auto is currently active. */
  get fullAutoActive(): boolean {
    return this.#level === 'full'
  }

  /** Clamp a requested level down to the org's maximum (ask < auto < full); no org cap means no clamp. */
  #clampToOrg(level: AutonomyLevel): AutonomyLevel {
    return this.#orgPolicy.maxAutonomyLevel ? clampAutonomy(level, this.#orgPolicy.maxAutonomyLevel) : level
  }

  /**
   * Change the autonomy level, enforced in code (ADR 0047). ask/auto need no consent and are clamped down to any org
   * maximum. Raising to `full` (full-auto) is the gated step: it REQUIRES a spending cap, a registered device key,
   * and a valid phone-signed one-time consent, and it is refused outright when the org caps autonomy below full.
   * On any refusal the level is left unchanged.
   */
  setLevel(level: AutonomyLevel, consent?: FullAutoConsent): SetLevelResult {
    if (level !== 'full') {
      // Leaving full-auto drops the stored consent; the stored payment PIN (vault) is cleared by the level dropping.
      this.#level = this.#clampToOrg(level)
      this.#consent = undefined
      return { ok: true, level: this.#level }
    }
    const refuse = (reason: Extract<SetLevelResult, { ok: false }>['reason']): SetLevelResult => ({
      ok: false,
      reason,
      level: this.#level,
    })
    if (this.#clampToOrg('full') !== 'full') return refuse('org-forbids-full')
    if (!this.#ledger) return refuse('no-cap')
    if (!consent) return refuse('consent-required')
    if (!this.#devicePublicKeyPem) return refuse('no-device-key')
    const verified = verifyConsent(
      consent.envelope,
      consent.signature,
      this.#devicePublicKeyPem,
      this.#consentMaxAgeMs !== undefined ? { now: this.#now(), maxAgeMs: this.#consentMaxAgeMs } : {},
    )
    if (!verified.ok) return refuse('consent-invalid')
    this.#level = 'full'
    this.#consent = consent
    return { ok: true, level: 'full' }
  }

  /**
   * Raise to full-auto after the CALLER verified the paired phone's chip signature over exactly this change (the
   * v1-compat phone link checks levelSignText, the way setSpendingCapVerified() follows a verified cap; ADR 0083). The
   * rest of the full-auto rule still holds here, in code: the org must allow it, a spending cap must be set and a
   * phone must be paired. Never call it without that check.
   */
  setFullAutoVerified(): SetLevelResult {
    const refuse = (reason: Extract<SetLevelResult, { ok: false }>['reason']): SetLevelResult => ({
      ok: false,
      reason,
      level: this.#level,
    })
    if (this.#clampToOrg('full') !== 'full') return refuse('org-forbids-full')
    if (!this.#ledger) return refuse('no-cap')
    if (!this.#devicePublicKeyPem) return refuse('no-device-key')
    this.#level = 'full'
    this.#consent = undefined
    return { ok: true, level: 'full' }
  }

  /** Turn full-auto off (a revoke or a device lock): the level drops to `ask` and the stored consent is cleared. */
  revokeFullAuto(): void {
    this.#level = 'ask'
    this.#consent = undefined
  }

  /** Alias for revokeFullAuto(): a device lock resets full-auto the same way. */
  lock(): void {
    this.revokeFullAuto()
  }

  /**
   * Set the spending cap without a signature. Allowed while onboarding (no cap yet, or no phone paired to sign with)
   * and, afterwards, only to LOWER the cap (same period, amount not higher): removing a brake needs the phone, adding
   * one never does (ADR 0047). Raising it or changing its period after a phone paired needs updateSpendingCap().
   */
  setSpendingCap(cap: SpendingCap): SetCapResult {
    const current = this.#ledger?.cap
    const onboarding = !current || !this.#devicePublicKeyPem
    const lowering =
      current !== undefined && cap.period === current.period && cap.amountKrw <= current.amountKrw
    if (!onboarding && !lowering) return { ok: false, reason: 'signature-required' }
    this.#applyCap(cap)
    return { ok: true, cap }
  }

  #applyCap(cap: SpendingCap): void {
    if (this.#ledger) this.#ledger.setCap(cap, this.#now())
    else this.#ledger = new SpendLedger(cap, this.#now())
  }

  /**
   * Change the spending cap with a phone-signed update (ADR 0047). Refused without a device key or a valid signature,
   * when the signed update is older than ten minutes, or when its nonce was already applied (no replay).
   */
  updateSpendingCap(signed: SignedCapUpdate): CapUpdateResult {
    if (!this.#devicePublicKeyPem) return { ok: false, reason: 'no-device-key' }
    if (!verifyCapUpdate(signed.envelope, signed.signature, this.#devicePublicKeyPem)) {
      return { ok: false, reason: 'bad-signature' }
    }
    if (Math.abs(this.#now() - signed.envelope.createdAt) > CAP_UPDATE_MAX_AGE_MS)
      return { ok: false, reason: 'expired' }
    if (this.#usedNonces.has(signed.envelope.nonce)) return { ok: false, reason: 'replayed' }
    this.#usedNonces.add(signed.envelope.nonce)
    const cap: SpendingCap = { amountKrw: signed.envelope.amountKrw, period: signed.envelope.period }
    this.#applyCap(cap)
    return { ok: true, cap }
  }

  /**
   * Set the spending cap after the CALLER verified the paired phone's signature over this exact cap. The v1-compat
   * phone link (legacy-phone.ts) verifies the shipped app's secure-chip signature (capSignText) itself, the way
   * approveVerified() follows a verified approval (ADR 0079). Never call it without that check.
   */
  setSpendingCapVerified(cap: SpendingCap): CapUpdateResult {
    if (!this.#devicePublicKeyPem) return { ok: false, reason: 'no-device-key' }
    this.#applyCap(cap)
    return { ok: true, cap }
  }

  /** The current spend state: won spent this period, the user cap, and the effective cap = min(user, org). */
  spending(): { spentThisPeriod: number; cap?: SpendingCap; effectiveCapKrw?: number } {
    const spent = this.#ledger?.spent(this.#now()) ?? 0
    const eff = effectiveCapKrw(this.#ledger?.cap.amountKrw, this.#orgPolicy.spendingCapKrw)
    const out: { spentThisPeriod: number; cap?: SpendingCap; effectiveCapKrw?: number } = {
      spentThisPeriod: spent,
    }
    if (this.#ledger) out.cap = this.#ledger.cap
    if (eff !== undefined) out.effectiveCapKrw = eff
    return out
  }

  /**
   * Register the phone's device public key — done at pairing. Approvals cannot be verified without it.
   * Accepts either an SPKI PEM (the v2 relay/HTTP pairing path) or a RAW 32-byte Ed25519 public key in base64url (the
   * shipped v1 phone's `signPub`, which the v1-compat pairing path passes straight through). A raw key is converted to
   * SPKI PEM so `hasDevice()` and the v2 verify paths stay uniform; the v1 phone's own approvals are verified over the
   * relay with its secure-chip keys, not this one (see legacy-phone.ts).
   *
   * The first pairing needs nothing beyond the caller's own gate (loopback token / one-time pairing code). Once a key
   * is registered, re-pairing the SAME key is fine, but a DIFFERENT key replaces the one that signs payments, so it
   * needs `proof`: a device change signed by the currently paired key over the exact new key (device-change.ts),
   * fresh (ten minutes) and single-use. Without a valid proof the paired key stays.
   */
  registerDevice(publicKey: string, proof?: DeviceChangeProof): RegisterDeviceResult {
    let pem: string
    try {
      pem = publicKey.includes('PUBLIC KEY') ? publicKey : ed25519PemFromRawPublicKey(publicKey)
    } catch {
      return { ok: false, reason: 'invalid-key' }
    }
    const current = this.#devicePublicKeyPem
    if (current === undefined) {
      this.#devicePublicKeyPem = pem
      this.#onDeviceKey?.(pem)
      // The first pairing mints the recovery code the person keeps in case they lose this phone (ADR 0065).
      this.#mintRecoveryCode()
      return { ok: true, replaced: false }
    }
    if (current.trim() === pem.trim()) return { ok: true, replaced: false }
    if (!proof) return { ok: false, reason: 'proof-required' }
    const env = proof.envelope
    const fresh =
      typeof env?.createdAt === 'number' && Math.abs(this.#now() - env.createdAt) <= DEVICE_CHANGE_MAX_AGE_MS
    if (
      !fresh ||
      env.newKeyHash !== deviceKeyHash(pem) ||
      this.#usedNonces.has(env.nonce) ||
      !verifyDeviceChange(env, proof.signature, current)
    ) {
      return { ok: false, reason: 'bad-proof' }
    }
    this.#usedNonces.add(env.nonce)
    this.#devicePublicKeyPem = pem
    this.#onDeviceKey?.(pem)
    // A new key starts without the old key's standing consent: full-auto must be re-consented from the new phone.
    if (this.#level === 'full') this.revokeFullAuto()
    return { ok: true, replaced: true }
  }

  /**
   * Replace the paired device key after the CALLER verified the paired phone's go-ahead for this exact new key: the
   * v1-compat phone link verifies the shipped app's secure-chip signature (deviceChangeSignText) itself, since that
   * app cannot sign the Ed25519 device-change proof registerDevice() takes (ADR 0079). Like a proven change, the new
   * key starts without full-auto consent. Never call it without that check.
   */
  replaceDeviceVerified(publicKey: string): RegisterDeviceResult {
    let pem: string
    try {
      pem = publicKey.includes('PUBLIC KEY') ? publicKey : ed25519PemFromRawPublicKey(publicKey)
    } catch {
      return { ok: false, reason: 'invalid-key' }
    }
    const current = this.#devicePublicKeyPem
    if (current === undefined) return this.registerDevice(publicKey)
    if (current.trim() === pem.trim()) return { ok: true, replaced: false }
    this.#devicePublicKeyPem = pem
    this.#onDeviceKey?.(pem)
    if (this.#level === 'full') this.revokeFullAuto()
    return { ok: true, replaced: true }
  }

  /**
   * The recovery code to show the person once, on the desktop, after the first pairing (ADR 0065). It stays available
   * until {@link recoveryCodeShown}; it is never sent to a phone or over the relay.
   */
  recoveryCode(): string | undefined {
    return this.#recoveryCode
  }

  /** The person said they kept the recovery code: drop the plain copy (only its hash stays). */
  recoveryCodeShown(): void {
    this.#recoveryCode = undefined
  }

  #mintRecoveryCode(): void {
    const code = newRecoveryCode()
    this.#recoveryCode = code
    this.#recoveryHash = hashRecoveryCode(code)
    this.#onRecoveryCodeHash?.(this.#recoveryHash)
  }

  /**
   * Forget the paired phone (lost-phone recovery, ADR 0065). LOCAL ONLY: the desktop calls it after the person
   * confirmed on screen (`confirmed`) and proved presence — the OS user check, or the recovery code. No relay or phone
   * path reaches this method. On success the device key is gone (so a new phone can pair with the code on screen),
   * full-auto is off, every waiting or signed approval is dropped and the work in progress stops; listeners (the phone
   * links) forget their paired phones and tokens. Every attempt is audit-logged, without the code.
   */
  forgetDevice(presence: LocalPresence, opts: { confirmed: boolean }): ForgetResult {
    const now = this.#now()
    const key = this.#devicePublicKeyPem ? deviceKeyHash(this.#devicePublicKeyPem).slice(0, 12) : undefined
    const refuse = (reason: Extract<ForgetResult, { ok: false }>['reason']): ForgetResult => {
      this.#audit?.({
        at: now,
        kind: 'device-forget-refused',
        via: presence.via,
        reason,
        ...(key ? { key } : {}),
      })
      return { ok: false, reason }
    }
    if (!this.#devicePublicKeyPem) return refuse('no-device')
    if (!opts.confirmed) return refuse('not-confirmed')
    if (presence.via === 'recovery-code') {
      if (now < this.#recoveryLockedUntil) return refuse('locked')
      if (!this.#recoveryHash) return refuse('no-code')
      if (!checkRecoveryCode(presence.code, this.#recoveryHash)) {
        this.#recoveryFailures += 1
        if (this.#recoveryFailures >= RECOVERY_MAX_FAILURES) {
          this.#recoveryFailures = 0
          this.#recoveryLockedUntil = now + RECOVERY_LOCK_MS
        }
        return refuse('bad-code')
      }
    }
    this.#recoveryFailures = 0
    this.stopAll()
    this.#devicePublicKeyPem = undefined
    this.revokeFullAuto()
    this.#recoveryHash = undefined
    this.#recoveryCode = undefined
    this.#onRecoveryCodeHash?.(undefined)
    this.#onDeviceForgotten?.()
    this.#audit?.({ at: now, kind: 'device-forgotten', via: presence.via, ...(key ? { key } : {}) })
    for (const l of this.#forgetListeners) {
      try {
        l()
      } catch {
        // A failing listener never keeps the phone paired elsewhere.
      }
    }
    return { ok: true }
  }

  /** Hear when the paired phone is forgotten (the phone links drop their phones and tokens). */
  onDeviceForgotten(cb: () => void): () => void {
    this.#forgetListeners.add(cb)
    return () => this.#forgetListeners.delete(cb)
  }

  /** Whether a phone has paired (a device public key is registered). The desktop's pairing screen reflects this. */
  hasDevice(): boolean {
    return this.#devicePublicKeyPem !== undefined
  }

  /** The approval cards still awaiting a phone signature, in registration order. */
  pending(): ApprovalCard[] {
    return [...this.#pending.values()].map(toCardFromPending)
  }

  /** Whether an action with this envelope hash has been signed and consumed (the resume seam reads this). */
  isApproved(hash: string): boolean {
    return this.#approved.has(hash)
  }

  /**
   * A message the person sent while a turn runs: inject it into that turn (ADR 0049). Returns false when no turn is
   * running, so the caller starts a new turn with it instead.
   */
  steer(text: string): boolean {
    return this.#run?.steer(text) ?? false
  }

  /** Queue a message to run after the current work, inside the running turn. False when no turn is running. */
  followUp(text: string): boolean {
    return this.#run?.followUp(text) ?? false
  }

  /**
   * The big stop (ADR 0064): stop everything Dool2 is doing now, at once. The running turn is aborted (its sub-agents
   * are aborted with it), background tasks are cancelled, the approval cards waiting for a signature are dropped (and
   * anything signed but not yet run is forgotten, so nothing resumes later), tabs handed to the person come back, and
   * every registered stopper (the phone link's sign-in sheets) stops its part. Listeners hear the summary. Never
   * refused: stopping only takes power away, so any screen the person uses may call it.
   */
  stopAll(): StopSummary {
    const summary: StopSummary = {
      turn: this.abort(),
      approvals: this.#pending.size,
      handoffs: this.#handoff.cancelAll(),
      requests: 0,
      tasks: 0,
    }
    this.#pending.clear()
    this.#approved.clear()
    // Background tasks (ADR 0062) stop too.
    for (const id of this.#tasks.keys()) if (this.cancelTask(id)) summary.tasks += 1
    // Hidden sessions (the proactive check and routines, ADR 0069) stop too.
    for (const run of this.#hiddenRuns) {
      run.abort()
      summary.tasks += 1
    }
    for (const stop of this.#stoppers) {
      try {
        const part = stop()
        if (part?.turn) summary.turn = true
        summary.requests += part?.requests ?? 0
        summary.tasks += part?.tasks ?? 0
      } catch {
        // One part failing to stop never keeps the rest running.
      }
    }
    for (const l of this.#stopListeners) {
      try {
        l(summary)
      } catch {
        // A failing listener never breaks the stop.
      }
    }
    return summary
  }

  /** Register a part that stops its own work on the big stop (sign-in sheets, background tasks). Returns an unregister. */
  addStopper(stop: Stopper): () => void {
    this.#stoppers.add(stop)
    return () => this.#stoppers.delete(stop)
  }

  /** Hear every big stop and what it stopped (the screens show it). Returns an unsubscribe. */
  onStopped(cb: (summary: StopSummary) => void): () => void {
    this.#stopListeners.add(cb)
    return () => this.#stopListeners.delete(cb)
  }

  /** Stop the running turn, if any. Returns whether one was running. */
  abort(): boolean {
    if (!this.#run) return false
    this.#run.abort()
    return true
  }

  /** Whether a turn is running now. */
  get running(): boolean {
    return this.#run !== undefined && !this.#run.finished
  }

  /** The review-pending site-skill drafts learned so far (empty when recording is off). The desktop reviews these. */
  drafts(): LocalDraft[] {
    return this.#learn?.store.list() ?? []
  }

  /**
   * Approve a review-pending draft (learn-by-watching, ADR 0046): write it as a user-local skill and reload the
   * library, so it matches from the next turn. A draft whose id a more trusted skill already uses is written under
   * `<id>-local`, because a user-local skill never replaces a built-in or official one. The draft leaves the queue.
   */
  approveDraft(id: string): ApproveDraftResult {
    const local = this.#localSkills
    if (!local) return { ok: false, reason: 'not-configured' }
    const draft = this.#learn?.store.byId(id)
    if (!draft) return { ok: false, reason: 'unknown-draft' }
    const taken = new Set(
      currentSkills(this.#skills)
        .filter((s) => s.meta.source !== 'user-local')
        .map((s) => s.meta.id),
    )
    const skillId = taken.has(draft.id) ? `${draft.id}-local` : draft.id
    if (!SKILL_ID.test(skillId)) return { ok: false, reason: 'bad-id' }
    const dir = join(local.dir, skillId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), draft.skill.markdown)
    // The sibling files a draft carries (functions, data.json, risk.json), only at the paths a skill folder has.
    for (const [rel, text] of Object.entries(draft.skill.files ?? {})) {
      if (!DRAFT_FILE.test(rel)) continue
      mkdirSync(join(dir, rel, '..'), { recursive: true })
      writeFileSync(join(dir, rel), text)
    }
    this.#learn?.store.remove(draft.id)
    const loaded = local.library?.reload()
    return { ok: true, skillId, path: join(dir, 'SKILL.md'), ...(loaded !== undefined ? { loaded } : {}) }
  }

  /** Discard a review-pending draft. Returns whether one was dropped. */
  discardDraft(id: string): boolean {
    return this.#learn?.store.remove(id) ?? false
  }

  /** The self-growing library KPIs (coverage of visited sites, click-free ratio), or undefined when recording is off. */
  coverage(): CoverageStats | undefined {
    return this.#learn?.store.coverage()
  }

  // --- what Dool2 knows (ADR 0061): the memory screen's API, the same ledger the `memory` tool uses ---------------

  /** The ledger itself (the proactive check reads and updates it, ADR 0069). */
  get memoryLedger(): MemoryStore {
    return this.#memory
  }

  /** Every ledger line, newest first. */
  memory(): MemoryEntry[] {
    return this.#memory.list().sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Delete one line (the person's choice on the memory screen). */
  forget(id: string): boolean {
    return this.#memory.remove(id)
  }

  /**
   * Add or replace a line from the memory screen. Written by the person, so a pref needs no provenance check; the
   * secret check still applies (the vault keeps those).
   */
  remember(write: Omit<MemoryWrite, 'by'>): { ok: true; entry: MemoryEntry } | { ok: false; reason: string } {
    const w: MemoryWrite = { ...write, by: 'person' }
    const check = checkMemoryWrite(w, [])
    if (!check.ok) return check
    return { ok: true, entry: this.#memory.upsert(w, this.#now()) }
  }

  /** Change whether the proactive check looks after a done line (ADR 0061). */
  setWatch(id: string, watch: boolean): boolean {
    const line = this.#memory.list().find((e) => e.id === id)
    if (!line || line.kind !== 'done') return false
    this.#memory.upsert(
      {
        kind: line.kind,
        what: line.what,
        value: line.value,
        ...(line.source ? { source: line.source } : {}),
        watch,
        by: line.by,
      },
      this.#now(),
    )
    return true
  }

  // --- cards to the person (ADR 0063) ------------------------------------------------------------------------------

  /** The cards waiting for an answer, oldest first. */
  asks(): AskCard[] {
    return [...this.#asks.values()].map((a) => a.card)
  }

  /**
   * The person answered a card (desktop, HTTP, phone). Answers that do not fit their item are dropped; a card with no
   * usable answer stays open. The waiting turn goes on with the answer.
   */
  answer(
    cardId: string,
    answers: readonly AskAnswer[],
  ): { ok: true } | { ok: false; reason: 'unknown-card' | 'no-answer' } {
    const open = this.#asks.get(cardId)
    if (!open) return { ok: false, reason: 'unknown-card' }
    const clean = cleanAnswers(open.card, answers)
    if (clean.length === 0) return { ok: false, reason: 'no-answer' }
    open.resolve(clean)
    return { ok: true }
  }

  /** Close a card without an answer (the person dismissed it). */
  dismissAsk(cardId: string): boolean {
    const open = this.#asks.get(cardId)
    if (!open) return false
    open.resolve(undefined)
    return true
  }

  /** Hear when a card opens or closes (answered, dismissed, timed out, stopped). Returns an unsubscribe. */
  onAsksChanged(cb: () => void): () => void {
    this.#askListeners.add(cb)
    return () => this.#askListeners.delete(cb)
  }

  #asksChanged(): void {
    for (const cb of this.#askListeners) {
      try {
        cb()
      } catch {
        // A failing listener never holds a card open.
      }
    }
  }

  /** Hold a card until it is answered, dismissed, timed out, or the turn stops. */
  #openAsk(card: AskCard, signal: AbortSignal): Promise<AskAnswer[] | undefined> {
    return new Promise((resolve) => {
      const done = (a: AskAnswer[] | undefined): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.#asks.delete(card.id)
        this.#asksChanged()
        resolve(a)
      }
      const onAbort = (): void => done(undefined)
      const timer = setTimeout(() => done(undefined), this.#askTimeoutMs)
      timer.unref?.()
      signal.addEventListener('abort', onAbort, { once: true })
      this.#asks.set(card.id, { card, resolve: done })
      this.#asksChanged()
      if (signal.aborted) done(undefined)
    })
  }

  // --- background task sessions (ADR 0062) -------------------------------------------------------------------------

  /** Every background task session, newest first. */
  tasks(): BackgroundTask[] {
    return [...this.#tasks.values()]
      .map(({ controller: _c, done: _d, ...t }) => t)
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  /** Cancel a running background task. */
  cancelTask(id: string): boolean {
    const t = this.#tasks.get(id)
    if (!t || t.status !== 'running') return false
    t.controller.abort()
    return true
  }

  /** The routines runner in use (the phone panel lists its routines), when one was set. */
  routineRunner(): ProactiveRunner | undefined {
    return this.#routines
  }

  /**
   * A hidden tab of its own for a side chat (ADR 0082), so it does not drive the tab the main chat works in. Undefined
   * when this session has no tabs to give (the turn then uses the session's bridges, as routines do).
   */
  async openSideTab(id: string): Promise<TaskTab | undefined> {
    return this.#openTab?.({ id, kind: 'work' }).catch(() => undefined)
  }

  /** The routines the `routines` hand works on (ADR 0074): the runner the schedule screen drives. */
  useRoutines(runner: ProactiveRunner | undefined): void {
    this.#routines = runner
  }

  /**
   * Start the brain ahead of the next message (ADR 0073): the app opened, or the person started typing on the PC or
   * opened the phone. Best effort and cheap to repeat: a brain that is already up, or a turn that is running, makes it a
   * no-op. The system prompt is the one the next turn carries (base + pinned; skills ride with the message, 0059).
   */
  async prewarm(): Promise<void> {
    if (this.#run || !this.#brain.prewarm) return
    try {
      const skills = this.#recipes
        ? [...currentSkills(this.#skills), ...this.#recipes.skills()]
        : currentSkills(this.#skills)
      const { system } = assembleSystemPrompt({ message: '' }, skills, {})
      await this.#brain.prewarm({ system })
    } catch {}
  }

  /** Wait for a background task to end (tests, shutdown). */
  async taskDone(id: string): Promise<void> {
    await this.#tasks.get(id)?.done
  }

  /** Start a background task session: a sub-agent turn of its own that does not hold up the conversation. */
  #startBackground(spec: TaskSpec, context: readonly Message[], level: AutonomyLevel): string {
    const id = `bg${++this.#taskSeq}`
    const controller = new RunController()
    const startedAt = this.#now()
    const emit = this.#onBackground
    const run = async (): Promise<void> => {
      const tab = await this.#openTab?.({
        id,
        kind: spec.kind,
        ...(spec.site ? { site: spec.site } : {}),
      }).catch(() => undefined)
      const brain = this.#subBrain?.(spec.kind) ?? this.#brain.subAgent?.({ kind: spec.kind }) ?? this.#brain
      let stop: 'done' | 'error' | 'aborted' = 'error'
      let summary = ''
      try {
        const result = await runTurn(
          {
            brain,
            bridges: tab?.bridges ?? this.#bridges,
            skills: currentSkills(this.#skills),
            level,
            classify: this.#classify ?? this.#daemonClassify(undefined),
            sideJobs: this.#sideJobs,
            finishCheck: false,
            subAgent: { kind: spec.kind, id },
            memory: { store: this.#memory },
            ...(this.#model !== undefined ? { model: this.#model } : {}),
          },
          {
            message: subAgentBrief(spec.kind, spec.goal),
            ...(spec.kind === 'work' ? { fork: context } : {}),
            controller,
          },
        )
        stop = result.stop
        const texts = result.transcript.filter((t) => t.kind === 'text') as { text: string }[]
        const approvals = result.approvals.filter((a) => a.status === 'approvalNeeded')
        for (const outcome of approvals)
          emit({ type: 'approvalNeeded', card: this.#registerApproval(outcome) })
        summary = formatSubResult(id, spec.kind, {
          summary: texts.at(-1)?.text ?? '',
          stop,
          approvalsNeeded: approvals.map((a) => a.label),
          questions: [],
        })
      } catch (err) {
        summary = formatSubResult(id, spec.kind, {
          summary: `It failed: ${err instanceof Error ? err.message : String(err)}`,
          stop: 'error',
          approvalsNeeded: [],
          questions: [],
        })
      } finally {
        await tab?.close().catch(() => {})
        if (brain !== this.#brain) await brain.close?.().catch(() => {})
      }
      const task = this.#tasks.get(id)
      if (task) Object.assign(task, { status: stop, endedAt: this.#now(), summary })
      this.#reports.push(summary)
      emit({ type: 'task', id, kind: spec.kind, phase: 'end', goal: spec.goal, stop, summary })
    }
    const done = run()
    this.#tasks.set(id, {
      id,
      kind: spec.kind,
      goal: spec.goal,
      status: 'running',
      startedAt,
      controller,
      done,
    })
    return id
  }

  /**
   * Run one turn. The engine drives the brain, the code hand, and the gate; Agentd then turns each `approvalNeeded`
   * into a signable ActionEnvelope + PendingApproval and streams every event through `onEvent`.
   */
  async send(message: string, opts: SendOptions = {}): Promise<SendResult> {
    const emit = opts.onEvent ?? (() => {})
    // A per-turn level may only make this turn stricter; never more autonomous than the session (ADR 0047).
    const level = opts.level ? clampAutonomy(opts.level, this.#level) : this.#level

    // The resume set for this turn: only hashes the daemon has actually verified + recorded as approved count, so a
    // client cannot pre-approve an action by passing an arbitrary hash. The engine then rebuilds each gated action's
    // binding from the live action and lets exactly the matching ones run (@dool2/approvals resolveApproval).
    // Each must still be inside its resume window (one approval life after it was signed); a stale one is dropped.
    const ttl = this.#approvalTtlMs ?? DEFAULT_TTL_MS
    const sentAt = Date.now()
    const approvedForTurn: ActionEnvelope[] = []
    for (const h of opts.approved ?? []) {
      const rec = this.#approved.get(h)
      if (!rec) continue
      if (sentAt - rec.approvedAt > ttl) {
        this.#approved.delete(h)
        continue
      }
      approvedForTurn.push(rec.envelope)
    }

    // The classifier that refines each acting call for the gate. A caller/constructor override wins; otherwise the
    // daemon's own classifier fills `merchantKnown` (from merchant memory) and `underCap` (from the spend ledger and
    // the effective cap) that only the daemon knows, and the merchant itself, which the envelope binds and the gate
    // log carries so a pay that actually runs can be recorded against the cap afterwards.
    const classify = this.#classify ?? this.#daemonClassify(opts.url)

    // Learn-by-watching (ADR 0046): start a recorder for this turn (when on). It captures the internal API calls off
    // CDP, while the acting page/vault bridges report the UI steps + login fields through the LearnController sink.
    const recorder = this.#learn && !opts.hidden ? await this.#learn.begin(message, opts.url) : undefined

    // Earlier skill notes go back into the history right after the message each rode with (ADR 0059).
    let noteGiven: string | undefined
    const history = opts.history?.flatMap((m) => {
      const note = m.role === 'user' ? this.#skillNotes.get(m.content) : undefined
      if (note === undefined) return [m]
      noteGiven = note
      return [m, { role: 'user' as const, content: note }]
    })

    const controller = new RunController()
    if (opts.signal?.aborted) controller.abort()
    opts.signal?.addEventListener('abort', () => controller.abort(), { once: true })
    if (!opts.hidden) this.#run = controller
    else this.#hiddenRuns.add(controller)
    // Reports of background tasks that finished since the last turn (ADR 0062), tagged as from another agent.
    const reports = opts.hidden ? [] : this.#reports.splice(0)
    let result: TurnResult
    try {
      result = await runTurn(
        {
          brain: this.#brain,
          bridges: opts.tab?.bridges ?? this.#bridges,
          // The library (built-in + pack + local), plus the recipes kept from requests that got done (ADR 0055).
          skills: this.#recipes
            ? [...currentSkills(this.#skills), ...this.#recipes.skills()]
            : currentSkills(this.#skills),
          level,
          classify,
          cache: this.#cache,
          sideJobs: this.#sideJobs,
          finishCheck: this.#finishCheck(),
          memory: {
            store: this.#memory,
            ...(this.#memoryRetriever ? { retriever: this.#memoryRetriever } : {}),
          },
          asker: (card, signal) => this.#openAsk(card, signal),
          tasks: {
            ...(this.#openTab ? { openTab: this.#openTab } : {}),
            ...(this.#subBrain ? { brainFor: this.#subBrain } : {}),
            background: (spec, context) => this.#startBackground(spec, context, level),
            cancel: (id) => this.cancelTask(id),
          },
          ...(this.#model !== undefined ? { model: this.#model } : {}),
          ...(approvedForTurn.length > 0 ? { approved: approvedForTurn } : {}),
          ...(this.#approvalTtlMs !== undefined ? { approvalTtlMs: this.#approvalTtlMs } : {}),
          hooks: { beforeToolCall: (call) => this.#handOffForAsk(call, controller, emit) },
        },
        {
          message,
          ...(opts.images?.length ? { images: opts.images } : {}),
          ...(opts.url !== undefined ? { url: opts.url } : {}),
          ...(history !== undefined ? { history } : {}),
          ...(noteGiven !== undefined ? { skillNoteGiven: noteGiven } : {}),
          ...(reports.length > 0 ? { agentReports: reports } : {}),
          controller,
          // Stream each item as it happens, so a client shows live progress instead of a dump at turn end.
          onEvent: (item) => emit(toTranscriptEvent(item)),
        },
      )
    } catch (err) {
      // Stop the recorder on failure too, so it never leaks a subscription; a partial turn is not drafted.
      if (recorder) this.#learn?.end(recorder)
      throw err
    } finally {
      if (this.#run === controller) this.#run = undefined
      this.#hiddenRuns.delete(controller)
    }

    if (result.skillNote !== undefined) {
      this.#skillNotes.delete(message)
      this.#skillNotes.set(message, result.skillNote)
      // Keep the memory small: only notes the capped history can still reach matter.
      while (this.#skillNotes.size > 200) {
        const oldest = this.#skillNotes.keys().next().value
        if (oldest === undefined) break
        this.#skillNotes.delete(oldest)
      }
    }

    // Single-use across the session: an approved action that actually ran this turn is spent.
    for (const hash of result.consumedApprovals) this.#approved.delete(hash)

    // The gate decisions (for the activity log / dashboard) and the after-the-fact notices for `notify` actions.
    for (const g of result.gateDecisions) {
      emit({
        type: 'gate',
        label: g.label,
        tier: g.tier,
        decision: g.decision,
        reason: g.reason,
        allowed: g.allowed,
        ...(g.amountKrw !== undefined ? { amountKrw: g.amountKrw } : {}),
      })
    }
    for (const text of result.notices) emit({ type: 'notice', text })

    // Record spend + grow merchant memory for pay actions that ACTUALLY ran this turn (ADR 0047): a `notify` pay at
    // full-auto, or a `sign` pay that was resumed after a phone signature (decision run, reason approved). Spend
    // counts against the cap only in full-auto; a merchant is remembered whenever a pay to it ran, at any level, so a
    // merchant paid once (even via a card) is known next time.
    const notices = [...result.notices]
    for (const g of result.gateDecisions) {
      if (g.tier !== 'pay' || !g.allowed) continue
      const ran = g.decision === 'notify' || (g.decision === 'run' && g.reason === 'approved')
      if (!ran) continue
      if (this.#ledger && level === 'full' && g.amountKrw !== undefined)
        this.#ledger.record(g.amountKrw, this.#now())
      if (g.merchant) this.#merchants.remember(g.merchant)
    }

    // Reviewer-as-notification at full-auto (ADR 0047): the small reviewer judges each auto-run contact/delete/pay; an
    // "unrelated" verdict becomes a recorded notification rather than a block (ask/auto keep the card/block behavior,
    // which the gate already produces as a `review`/`sign` outcome below). The action already ran — we only notify.
    if (level === 'full' && this.#reviewer) {
      for (const g of result.gateDecisions) {
        if (!g.allowed || g.tier === 'read' || g.tier === 'act') continue
        const ran = g.decision === 'notify' || (g.decision === 'run' && g.reason === 'approved')
        if (!ran) continue
        const verdict = this.#reviewer({ message, label: g.label, tier: g.tier })
        if (verdict.related) continue
        const text = `Reviewer flagged "${g.label}" as possibly unrelated to your request${
          verdict.reason ? ` (${verdict.reason})` : ''
        }; it ran under full-auto and you are being notified.`
        notices.push(text)
        emit({ type: 'notice', text })
      }
    }

    // Turn each gated-but-not-run action into either a signable approval card or a blocked notice.
    const approvalsNeeded: ApprovalCard[] = []
    const blocked: SendResult['blocked'] = []
    for (const outcome of result.approvals) {
      if (outcome.status === 'blocked') {
        blocked.push({ label: outcome.label, tier: outcome.tier, reason: outcome.reason })
        emit({ type: 'blocked', label: outcome.label, tier: outcome.tier, reason: outcome.reason })
        continue
      }
      const card = this.#registerApproval(outcome)
      approvalsNeeded.push(card)
      emit({ type: 'approvalNeeded', card })
    }

    // Fold the turn's recording into a review-pending local draft and tell the client a draft appeared.
    const learned = recorder ? this.#learn?.end(recorder) : undefined
    if (learned) {
      emit({
        type: 'draft',
        id: learned.draft.id,
        host: learned.draft.host,
        needsReview: true,
        merged: learned.merged,
        coverage: this.#learn?.store.coverage() ?? { covered: 0, total: 0, clickFreeRatio: 0 },
      })
    }

    // Recipes (ADR 0055): keep the steps of a request that got done, for the next request like it.
    // Offered/hit/miss were streamed live; count them on each recipe and forget one that keeps stopping.
    for (const id of this.#recipes?.record(result.recipes) ?? [])
      emit({ type: 'recipe', event: 'forgot', id })
    const saved = opts.hidden ? undefined : this.#recipes?.capture(message, opts.url, result)
    if (saved) emit({ type: 'recipe', event: 'saved', ...saved })

    return {
      system: result.system,
      ...(result.skillNote ? { skillNote: result.skillNote } : {}),
      transcript: result.transcript,
      gateDecisions: result.gateDecisions,
      notices,
      approvalsNeeded,
      blocked,
      stop: result.stop,
    }
  }

  /**
   * The daemon's own action classifier: it starts from the engine's defaultClassify (tier + amount from the page) and,
   * for a pay, adds the two facts only the daemon holds — `merchantKnown` from merchant memory and `underCap` from the
   * spend ledger against the effective cap (min of the user cap and any org ceiling). It also names the merchant (from
   * the live target's origin, else the page), which the approval envelope binds and the gate log carries.
   */
  #daemonClassify(turnUrl: string | undefined): ActionClassifier {
    const ledger = this.#ledger
    const merchants = this.#merchants
    const orgCap = this.#orgPolicy.spendingCapKrw
    const now = this.#now
    return (action, ctx) => {
      const base = defaultClassify(action, ctx)
      if (base.tier !== 'pay') return base
      const merchant = normalizeMerchant(ctx.described?.origin ?? ctx.snapshot?.url ?? turnUrl ?? '')
      const refined: RefinedAction = { ...base }
      if (merchant) {
        refined.merchant = merchant
        refined.merchantKnown = merchants.has(merchant)
      }
      if (ledger && base.amountKrw !== undefined) {
        const eff = effectiveCapKrw(ledger.cap.amountKrw, orgCap)
        if (eff !== undefined) refined.underCap = !ledger.wouldExceed(base.amountKrw, eff, now())
      }
      return refined
    }
  }

  /**
   * Verify a phone signature over a pending approval and, on success, consume it and record it as approved.
   *
   * Steps (all must hold): the hash is one we are waiting on; a device key is registered; the signature verifies for
   * this exact envelope and the envelope is unexpired and its nonce unspent (ApprovalStore.verifyAndConsume). Whether
   * the action about to run IS the approved one is checked at execution time, not here: the engine rebuilds the
   * binding from the live action and compares it with this envelope's (@dool2/approvals resolveApproval).
   *
   * Resume seam (now wired): the engine throws inside the sandbox so a `sign` action never runs, and the turn
   * finishes with the action surfaced here. approve() verifies the signature, consumes the nonce, and records the
   * envelope in #approved by its hash. The phone→daemon→resume sequence that actually presses the button is:
   *   1. send(message)            → the gate stops a `sign` action; the turn ends with an approvalNeeded card (hash H).
   *   2. phone signs H            → approve(H, signature) verifies + consumes, and records H in #approved.
   *   3. send(message, { approved: [H] })  → the engine rebuilds the action's binding from the live page; if it equals
   *      the approved envelope's, the action runs once, else it is refused with what changed. The envelope is then
   *      dropped from #approved (result.consumedApprovals), so the one signature clears exactly one run.
   */
  approve(hash: string, signature: string, now: number = Date.now()): ApproveResult {
    const pending = this.#pending.get(hash)
    if (!pending) return { ok: false, reason: 'unknown-hash' }
    if (!this.#devicePublicKeyPem) return { ok: false, reason: 'no-device-key' }

    // Expiry rides on the pending record's real mint time, not the envelope's canonical (zeroed) createdAt (the
    // timestamp is kept out of the hash so the engine can reproduce it on resume — see @dool2/approvals action.ts).
    const consumed = this.#store.verifyAndConsume(
      pending.envelope,
      signature,
      this.#devicePublicKeyPem,
      now,
      pending.createdAt,
    )
    if (!consumed.ok) return { ok: false, reason: consumed.reason }

    return this.#recordApproved(pending, now)
  }

  /**
   * Resume a v1-compat (legacy phone) approval whose free-text signature the relay bridge has ALREADY verified against
   * the phone's registered approve-keys — the P-256 secure-chip key (`SHA256withECDSA`), or the Ed25519 pairing key as
   * the fallback (ADR 0043). It is the sibling of {@link approve} for the shipped v1 wire, where the phone signs
   * `approvalSignText(view, decision, choice)` rather than the envelope hash, so the Ed25519-over-hash check
   * ({@link verifyApproval}) cannot apply. Every OTHER guard is kept identical to approve(): the hash must be pending,
   * a device key must be registered, and the envelope must be unexpired and its nonce unspent (ApprovalStore.consume);
   * the live action is matched against it at execution time. On success the envelope is recorded in #approved by its
   * hash, exactly as approve() does, so the same resume seam (send with { approved: [hash] }) presses the real gated
   * action. The v2 approve() path is untouched and still signature-checked.
   */
  approveVerified(hash: string, now: number = Date.now()): ApproveResult {
    const pending = this.#pending.get(hash)
    if (!pending) return { ok: false, reason: 'unknown-hash' }
    if (!this.#devicePublicKeyPem) return { ok: false, reason: 'no-device-key' }
    const consumed = this.#store.consume(pending.envelope, now, pending.createdAt)
    if (!consumed.ok) return { ok: false, reason: consumed.reason }
    return this.#recordApproved(pending, now)
  }

  // --- internals ----------------------------------------------------------------------------------------------------

  /**
   * An `ask` for a CAPTCHA or an identity check hands the tab page.* works in to the person (ADR 0056) and waits until
   * they press Done (or the turn stops); then the brain reads what happened and carries on. Any other ask, or one with
   * no open tab, goes on as a plain question.
   */
  async #handOffForAsk(
    call: { id: string; name: string; args: unknown },
    controller: RunController,
    emit: (event: AgentdEvent) => void,
  ): Promise<{ result: { id: string; content: string } } | undefined> {
    if (call.name !== 'ask') return undefined
    const args = (call.args ?? {}) as { question?: unknown; reason?: unknown }
    const why = args.reason === 'captcha' || args.reason === 'identity' ? args.reason : undefined
    if (!why) return undefined
    const tabId = this.#bridges.page.currentTab?.()
    if (tabId === undefined) return undefined
    const reason = typeof args.question === 'string' ? args.question : ''
    const pending = this.#handoff.begin({ tabId, reason, why, signal: controller.signal })
    const view = this.#handoff.get(tabId)
    const id = view?.id ?? ''
    emit({ type: 'handoff', state: 'start', id, tabId, reason: view?.reason ?? reason, why })
    const end = await pending
    emit({
      type: 'handoff',
      state: 'end',
      id,
      tabId,
      reason: view?.reason ?? reason,
      why,
      outcome: end.outcome,
    })
    const content =
      end.outcome === 'done'
        ? `The tab was handed to the person for ${why === 'captcha' ? 'the CAPTCHA' : 'the identity check'}; they pressed Done on the ${end.by === 'pc' ? 'PC' : 'phone'} and the tab is Dool2's again. The page may have moved: take a fresh snapshot and carry on.`
        : "The hand-off of the tab to the person was cancelled before they finished; the tab is Dool2's again."
    return { result: { id: call.id, content } }
  }

  /**
   * Record an already-consumed pending approval in #approved by its hash, with when it was signed (the resume window
   * starts there). Shared by approve() (v2, signature over the hash) and approveVerified() (v1-compat, free-text
   * signature verified by the relay bridge). The live action is matched against the envelope when it runs.
   */
  #recordApproved(pending: PendingApproval, approvedAt: number): ApproveResult {
    this.#pending.delete(pending.hash)
    this.#approved.set(pending.hash, { envelope: pending.envelope, approvedAt })
    return { ok: true, envelope: pending.envelope }
  }

  /**
   * Register an `approvalNeeded` outcome as a pending, signable approval. The envelope + hash come straight from the
   * engine (issued by @dool2/approvals envelopeForAction with its real issuedAt), so the card the phone signs is the
   * envelope the engine bound to the live action. Expiry is measured from its issue time.
   */
  #registerApproval(outcome: ApprovalOutcome): ApprovalCard {
    const pending = pendingApproval(
      outcome.envelope,
      this.#approvalTtlMs,
      outcome.envelope.issuedAt ?? Date.now(),
    )
    this.#pending.set(pending.hash, pending)
    return { ...toCardFromPending(pending), reason: outcome.reason }
  }
}

function toCardFromPending(pending: PendingApproval): ApprovalCard {
  const { envelope } = pending
  return {
    hash: pending.hash,
    envelope,
    label: envelope.label,
    tier: envelope.tier,
    reason: '',
    ...(envelope.amountKrw !== undefined ? { amountKrw: envelope.amountKrw } : {}),
    expiresAt: pending.expiresAt,
  }
}

function toTranscriptEvent(item: TranscriptItem | StatusItem): AgentdEvent {
  switch (item.kind) {
    case 'status':
      return { type: 'status', phase: item.phase }
    case 'text':
      return { type: 'text', text: item.text }
    case 'thinking':
      return { type: 'thinking', text: item.text }
    case 'tool_call':
      return { type: 'tool_call', name: item.call.name, id: item.call.id, args: item.call.args }
    case 'tool_result':
      return {
        type: 'tool_result',
        id: item.result.id,
        content: item.result.content,
        ...(item.result.isError !== undefined ? { isError: item.result.isError } : {}),
      }
    case 'notice':
      return { type: 'notice', text: item.text }
    case 'steer':
      return { type: 'steer', text: item.text }
    case 'usage':
      return {
        type: 'usage',
        round: item.round,
        cacheHitRate: item.cacheHitRate,
        ...(item.missCause !== undefined ? { missCause: item.missCause } : {}),
        ...(item.usage ? { input: item.usage.input, output: item.usage.output } : {}),
        ...(item.usage?.cacheRead !== undefined ? { cacheRead: item.usage.cacheRead } : {}),
        ...(item.usage?.cacheWrite !== undefined ? { cacheWrite: item.usage.cacheWrite } : {}),
      }
    case 'contract':
      return {
        type: 'contract',
        goal: item.contract.goal,
        doneWhen: item.contract.done_when,
        needsPerson: item.contract.needs_person,
        risky: item.contract.risky,
      }
    case 'finish_check':
      return {
        type: 'finish_check',
        outcome: item.outcome,
        ...(item.reason !== undefined ? { reason: item.reason } : {}),
        missing: item.missing,
        unsourced: item.unsourced,
        continues: item.continues,
      }
    case 'compaction':
      return {
        type: 'compaction',
        mode: item.mode,
        beforeTokens: item.beforeTokens,
        afterTokens: item.afterTokens,
        folded: item.folded,
      }
    case 'metric':
      return { type: 'metric', ...item.metric }
    case 'recipe': {
      const { kind: _kind, ...event } = item
      return { type: 'recipe', ...event }
    }
    case 'memory':
      return { type: 'memory', ids: item.ids }
    case 'ask':
      return { type: 'ask', card: item.card }
    case 'answer':
      return { type: 'answer', cardId: item.cardId, answers: item.answers }
    case 'task':
      return {
        type: 'task',
        id: item.id,
        kind: item.taskKind,
        phase: item.phase,
        goal: item.goal,
        ...(item.stop !== undefined ? { stop: item.stop } : {}),
      }
    case 'turn_end':
      return { type: 'turn_end', stop: item.stop === 'tool' ? 'done' : item.stop }
  }
}

/** Re-export the hash helper so a client can confirm the hash it signs matches the card. */
export { envelopeHash }
