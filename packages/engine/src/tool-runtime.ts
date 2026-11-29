// The tool handler: one object that runs a ToolCall and returns a ToolResult, through a fresh sandbox and the autonomy
// gate. It is the single place a `code` call turns into sandbox execution with every acting bridge call weighed by the
// gate (ADR 0047), and the small tools (ask/approve/task/memory) handled minimally. Both the in-process turn loop
// (engine.ts, for the API-key and scripted brains) and the MCP tool server (the subscription CLIs) call `handle` — so
// a CLI `code` call runs in the SAME sandbox and passes the SAME gate, never bypassing it. Secrets never cross it: a
// ToolResult carries only masked values and gate outcomes, never a password/card/PIN.

import {
  type ActionEnvelope,
  type ActionForEnvelope,
  envelopeForAction,
  envelopeHash,
  resolveApproval,
  targetFingerprint,
} from '@dool2/approvals'
import {
  type AutonomyLevel,
  decide,
  type GateDecision,
  type GatedAction,
  type ToolCall,
  type ToolHandler,
  type ToolResult,
} from '@dool2/core'
import {
  type HostBridges,
  type PageSnapshot,
  type PcSnapshot,
  type RunContext,
  Sandbox,
  type SandboxLimits,
  type SandboxResult,
  type TargetDescription,
} from '@dool2/sandbox'
import { maskSecretsInText } from '@dool2/vault'
import {
  type ActionClassifier,
  defaultClassify,
  type RefinedAction,
  type SafeWritePolicy,
} from './classify.js'
import { isSubmitKey } from './effects.js'
import { type MemoryToolContext, runMemoryTool } from './memory.js'
import { readRecipient, type TypedValue } from './recipient.js'

/** One decision the gate made while a tool ran, for the activity log / dashboard. */
export interface GateDecisionLog {
  /** The human label from the acting call (button text, "Pay 50,000 won"). */
  label: string
  tier: GatedAction['tier']
  decision: GateDecision
  reason: string
  /** Whether the action was allowed to run (true for `run`/`notify`). */
  allowed: boolean
  amountKrw?: number
  /** The merchant a pay goes to, when the classifier knew it. */
  merchant?: string
}

/** A gated action that did not run: it needs a phone signature/review, or it was blocked over a hard cap. */
export interface ApprovalOutcome {
  status: 'approvalNeeded' | 'blocked'
  label: string
  tier: GatedAction['tier']
  decision: GateDecision
  reason: string
  amountKrw?: number
  /**
   * The envelope this action binds to, issued by @dool2/approvals envelopeForAction: the bound facts (origin, target
   * fingerprint, amount, merchant/recipient, provenance), their binding hash, and a real issued/expiry window. The
   * daemon registers THIS envelope as the approval card; on resume the engine rebuilds the binding from the live action
   * and runs it only when it matches.
   */
  envelope: ActionEnvelope
  /** sha256 hex of {@link envelope}. The approval-card hash, the phone-signed value, and the resume lookup key. */
  hash: string
}

export interface ToolRuntimeOptions {
  /** The host bridges the code hand drives (fakes in tests; the real browser/vault/pc/fs in the daemon). */
  bridges: HostBridges
  /**
   * The person's own words in this conversation (request + earlier messages), so a pay/contact recipient they never
   * named is marked as coming from the page (ADR 0060).
   */
  userText?: string | (() => string)
  /** Recipients the person keeps (contacts, vault item names), when known. */
  knownRecipients?: readonly string[]
  /** The autonomy level the user chose. Default `ask`. */
  level?: AutonomyLevel
  /** How an acting call is refined for the gate. Default inspects the latest snapshot (see defaultClassify). */
  classify?: ActionClassifier
  /** Skill-declared safe write requests (see SafeWritePolicy). Unset: every write fetch is at least `contact`. */
  isSafeWrite?: SafeWritePolicy
  /** Sandbox limits override, mostly for tests. */
  limits?: Partial<SandboxLimits>
  /**
   * The resume seam (ADR 0047): envelopes the phone signed and the daemon verified (unspent, within their window). A
   * gated action runs only when its LIVE binding equals one of these; each clears one run.
   */
  approved?: readonly ActionEnvelope[]
  /** The clock envelopes are issued on (Unix ms). Default Date.now. */
  now?: () => number
  /** Life of an issued approval. Default @dool2/approvals DEFAULT_TTL_MS. */
  approvalTtlMs?: number
  /**
   * Script run once in the sandbox before the first `code` call (the matched skills' functions, see skill-hand.ts).
   * It runs through the same bridges and gate as any code.
   */
  prelude?: string
  /** Data code passed to `__dool2_note` (recipe hits and misses, ADR 0055), with the code call id. */
  onNote?: (note: unknown, callId: string) => void
  /**
   * What Dool2 knows (ADR 0061): the ledger the `memory` tool reads and writes, and who said what (the provenance
   * check for prefs). Omitted → the `memory` tool says no ledger is attached.
   */
  memory?: Omit<MemoryToolContext, 'now'>
  /**
   * A narrower rule on top of the gate (an explore sub-agent's read-only scope, ADR 0062): a reason refuses the action
   * before the gate weighs it; the code sees a rejection that says why.
   */
  restrict?: (action: GatedAction, refined: RefinedAction) => string | undefined
  /** Runs a `task` call (sub-agents, ADR 0062). Omitted → the tool says sub-agents are not available here. */
  task?: ToolHandler
  /** Runs `ask` and `approve` calls as cards the person answers (ADR 0063). Omitted → the question is only noted. */
  ask?: ToolHandler
}

/** The page node an acting call targeted, as the latest snapshot named it, and the page it was on. */
export interface CodeRunTarget {
  role: string
  name?: string
  /** The page address when the call ran (from the latest snapshot or goto). */
  url?: string
}

/**
 * What one `code` call did, for recipe capture (ADR 0055): its source, whether it worked, when it ran, and for each
 * ref it acted on, the node that ref named at the time, so the same element can be found again on a later page whose
 * refs differ. Holds no typed value and no secret: refs, roles and visible names only.
 */
export interface CodeRun {
  /** The tool call id. */
  id: string
  code: string
  /** The run ended without an error and without a pending approval. */
  ok: boolean
  /** Unix ms the call started, and how long it took. */
  startedAt: number
  ms: number
  /** Acting calls the gate let run (goto/click/type/press/write fetch, vault fills). */
  acts: number
  /** ref -> the node it named when the call acted on it. */
  refs: Record<string, CodeRunTarget>
  /** The page address when the run started and when it ended, when known. */
  urlBefore?: string
  urlAfter?: string
  /** Acting calls the gate weighed above `act` (pay, contact, delete), with the node name, for raise-only risk. */
  risky: { tier: GatedAction['tier']; name?: string; label: string }[]
}

/**
 * A tool handler bound to one sandbox + gate, plus the gate outcomes it accumulated. Build one per turn; dispose it
 * when the turn ends so its code scope does not leak. `handle` is the @dool2/core ToolHandler — pass it to the MCP
 * server for a CLI brain, or call it directly from the turn loop.
 */
export interface ToolRuntime {
  readonly handle: ToolHandler
  /** Every gate decision so far, in order. */
  readonly gateDecisions: GateDecisionLog[]
  /** Actions that need a phone signature/review, or were blocked, in order. */
  readonly approvals: ApprovalOutcome[]
  /** Short human notes for `notify` decisions. */
  readonly notices: string[]
  /** Envelope hashes of pre-approved actions that actually ran (the resume seam fired). Single-use. */
  readonly consumedApprovals: string[]
  /** Every `code` call so far, in order (recipe capture, ADR 0055). */
  readonly codeRuns: CodeRun[]
  dispose(): void
}

/** Thrown inside the sandbox onAction hook to stop an action the gate did not clear. Carries the outcome. */
export class GateStopError extends Error {
  readonly outcome: ApprovalOutcome
  constructor(outcome: ApprovalOutcome) {
    super(`gate ${outcome.decision}: ${outcome.label}`)
    this.name = 'GateStopError'
    this.outcome = outcome
  }
}

/** Build the per-turn tool runtime: a sandbox whose acting calls pass the gate, exposed as a ToolHandler. */
export function createToolRuntime(opts: ToolRuntimeOptions): ToolRuntime {
  const level: AutonomyLevel = opts.level ?? 'ask'
  const classify = opts.classify ?? defaultClassify

  const gateDecisions: GateDecisionLog[] = []
  const approvals: ApprovalOutcome[] = []
  const notices: string[] = []
  const consumed = new Set<string>()
  const approvedEnvelopes = opts.approved ?? []
  const now = opts.now ?? Date.now

  // Remember the latest page snapshot so the classifier can read the acted node (pay button, amount, ...).
  let lastSnapshot: PageSnapshot | undefined
  let lastPcSnapshot: PcSnapshot | undefined
  // The page address now, as far as the runtime saw it (the last snapshot or goto), for the code-run trace.
  let pageUrl: string | undefined
  // The ref last typed into: what has focus when Enter follows, if the page cannot be described live.
  let focusRef: string | undefined
  // What the brain typed into the page since the last navigation, with each field's label: the recipient of a submit.
  let typed: TypedValue[] = []
  const bridges = wrapBridges(
    opts.bridges,
    (s) => {
      lastSnapshot = s
      pageUrl = s.url || pageUrl
    },
    (s) => {
      lastPcSnapshot = s
    },
    (url) => {
      pageUrl = url
      typed = []
    },
    (ref, text) => {
      const label = lastSnapshot?.nodes.find((n) => n.ref === ref)?.name
      typed = [...typed.slice(-19), { text, ...(label ? { label } : {}) }]
    },
  )

  // Read the live target of a click (the ref's element) or of Enter/Space (the focused element) from the page, so the
  // classifier weighs what the action really presses rather than its label. Read-only; a failure falls back to the
  // snapshot (the classifier unions both, so a missing description never lowers a tier).
  const describe = async (action: GatedAction): Promise<TargetDescription | undefined> => {
    const fn = opts.bridges.page.describe
    const t = action.target
    if (!fn || !t) return undefined
    try {
      if (t.kind === 'page-ref' && t.method === 'click') return await fn.call(opts.bridges.page, t.ref)
      if (t.kind === 'page-key' && isSubmitKey(t.key)) return await fn.call(opts.bridges.page)
    } catch {
      return undefined
    }
    return undefined
  }

  // Pending approvals per `code` tool call, keyed by the call id. A CLI brain can issue several MCP tool calls at once;
  // each call's outcomes stay with that call, so one call's approval card never lands in (or is lost from) another's
  // result. The sandbox's onAction hook pushes into the run's list and throws, so the acting bridge call never runs.
  const pendingByCall = new Map<string, ApprovalOutcome[]>()
  // The trace of each code call, keyed by call id while it runs (recipe capture).
  const codeRuns: CodeRun[] = []
  const traceByCall = new Map<string, CodeRun>()

  const onAction = async (action: GatedAction, run: RunContext): Promise<void> => {
    const described = await describe(action)
    const refined = classify(action, {
      ...(lastSnapshot !== undefined ? { snapshot: lastSnapshot } : {}),
      ...(described !== undefined ? { described } : {}),
      ...(focusRef !== undefined ? { focusRef } : {}),
      ...(lastPcSnapshot !== undefined ? { pcSnapshot: lastPcSnapshot } : {}),
      ...(opts.isSafeWrite !== undefined ? { isSafeWrite: opts.isSafeWrite } : {}),
    })
    if (action.target?.kind === 'page-ref' && action.target.method === 'type') focusRef = action.target.ref
    const refused = opts.restrict?.(action, refined)
    if (refused !== undefined) {
      gateDecisions.push({
        label: action.label,
        tier: refined.tier,
        decision: 'block',
        reason: `restricted: ${refused}`,
        allowed: false,
      })
      throw new Error(`Refused "${action.label}": ${refused}.`)
    }
    const ctx = {
      ...(refined.amountKrw !== undefined ? { amountKrw: refined.amountKrw } : {}),
      ...(refined.merchantKnown !== undefined ? { merchantKnown: refined.merchantKnown } : {}),
      ...(refined.underCap !== undefined ? { underCap: refined.underCap } : {}),
    }
    const decided = decide(level, refined.tier, ctx)
    const { decision } = decided
    let { reason } = decided
    const amount = refined.amountKrw !== undefined ? { amountKrw: refined.amountKrw } : {}
    const merchant = refined.merchant !== undefined ? { merchant: refined.merchant } : {}

    // The facts the approval binds to, rebuilt from the live action every time (never taken from a hash handed back).
    const origin = refined.target?.origin ?? originOf(lastSnapshot?.url)
    const fingerprint = targetFingerprint(action.target, refined.target)
    const pageDerived = action.target?.kind.startsWith('page-') === true
    // Who a pay/contact goes to, from what the action itself carries, and whether only the page named them.
    const reading =
      refined.recipient === undefined
        ? readRecipient({
            action,
            tier: refined.tier,
            ...(described !== undefined ? { described } : {}),
            ...(lastSnapshot !== undefined ? { snapshot: lastSnapshot } : {}),
            typed,
            ...(opts.userText !== undefined
              ? { userText: typeof opts.userText === 'function' ? opts.userText() : opts.userText }
              : {}),
            ...(opts.knownRecipients !== undefined ? { known: opts.knownRecipients } : {}),
          })
        : undefined
    const recipient = refined.recipient ?? reading?.recipient
    const facts: ActionForEnvelope = {
      tier: refined.tier,
      label: action.label,
      ...amount,
      ...merchant,
      ...(recipient !== undefined ? { recipient } : {}),
      ...(reading ? { recipientFrom: reading.from } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(fingerprint !== undefined ? { target: fingerprint } : {}),
      ...(pageDerived ? { provenance: 'page' as const } : {}),
    }

    // Resume seam: an action the phone already approved runs once, but only if the live action still binds to it.
    let mismatch: string | undefined
    if ((decision === 'sign' || decision === 'review') && approvedEnvelopes.length > 0) {
      const open = approvedEnvelopes.filter((e) => !consumed.has(envelopeHash(e)))
      const r = resolveApproval(facts, open)
      if (r?.ok) {
        traceAction(run.id, action, refined.tier)
        consumed.add(envelopeHash(r.envelope))
        gateDecisions.push({
          label: action.label,
          tier: refined.tier,
          decision: 'run',
          reason: 'approved',
          allowed: true,
          ...amount,
          ...merchant,
        })
        return
      }
      if (r && !r.ok) {
        mismatch = r.reason
        reason = `mismatch: ${r.reason}`
      }
    }

    const envelope = envelopeForAction(facts, {
      now: now(),
      ...(opts.approvalTtlMs !== undefined ? { ttlMs: opts.approvalTtlMs } : {}),
    })
    const hash = envelopeHash(envelope)

    const allowed = mismatch === undefined && (decision === 'run' || decision === 'notify')
    gateDecisions.push({
      label: action.label,
      tier: refined.tier,
      decision,
      reason,
      allowed,
      ...amount,
      ...merchant,
    })
    if (decision === 'notify') notices.push(`done: ${action.label} (${reason})`)
    if (allowed) traceAction(run.id, action, refined.tier)
    if (allowed) return
    const outcome: ApprovalOutcome = {
      status: decision === 'block' ? 'blocked' : 'approvalNeeded',
      label: action.label,
      tier: refined.tier,
      decision,
      reason,
      envelope,
      hash,
      ...amount,
    }
    pendingByCall.get(run.id)?.push(outcome)
    approvals.push(outcome)
    // Throw so the acting bridge call does not run. The code snippet sees a rejection; the handler turns the pending
    // outcome into a readable tool result (never "stop" — a safety order is the one allowed exception).
    throw new GateStopError(outcome)
  }

  /** Note an acting call that ran in the trace of its code call: the node its ref named, and a raised tier. */
  function traceAction(callId: string, action: GatedAction, tier: GatedAction['tier']): void {
    const trace = traceByCall.get(callId)
    if (!trace) return
    trace.acts++
    const t = action.target
    const node = t?.kind === 'page-ref' ? lastSnapshot?.nodes.find((n) => n.ref === t.ref) : undefined
    if (t?.kind === 'page-ref' && node && !(t.ref in trace.refs)) {
      trace.refs[t.ref] = {
        role: node.role,
        ...(node.name !== undefined ? { name: node.name } : {}),
        ...(pageUrl !== undefined ? { url: pageUrl } : {}),
      }
    }
    if (tier === 'pay' || tier === 'contact' || tier === 'delete')
      trace.risky.push({
        tier,
        label: action.label,
        ...(node?.name !== undefined ? { name: node.name } : {}),
      })
  }

  const onNote = opts.onNote
  const sandbox = new Sandbox({
    bridges,
    onAction,
    ...(onNote ? { onNote: (note: unknown, run: RunContext) => onNote(note, run.id) } : {}),
    ...(opts.limits !== undefined ? { limits: opts.limits } : {}),
  })

  let preludePending = opts.prelude

  const handle: ToolHandler = async (call) => {
    switch (call.name) {
      case 'code':
        return runCode(call)
      case 'ask':
        if (opts.ask) return opts.ask(call)
        return {
          id: call.id,
          content: `Asked the user: ${fieldOf(call.args, 'question') ?? stringify(call.args)}`,
        }
      case 'approve':
        if (opts.ask) return opts.ask(call)
        return {
          id: call.id,
          content: `Requested a phone signature for: ${fieldOf(call.args, 'label') ?? stringify(call.args)}`,
        }
      case 'task':
        if (opts.task) return opts.task(call)
        return {
          id: call.id,
          content:
            'Sub-agents are not available here, so nothing was started. The work can be done directly with the code tool.',
          isError: true,
        }
      case 'memory': {
        if (!opts.memory) {
          return {
            id: call.id,
            content:
              'No memory ledger is attached in this session, so nothing was found or saved. The answer may be on the person’s accounts, mail, connected services or files.',
            isError: true,
          }
        }
        const r = runMemoryTool(call.args, { ...opts.memory, now })
        return { id: call.id, content: maskSecretsInText(r.content), ...(r.isError ? { isError: true } : {}) }
      }
      default:
        return { id: call.id, content: `Unknown tool: ${String(call.name)}`, isError: true }
    }
  }

  // The single place a code run turns into model text. Everything the sandbox hands back — printed lines, the value
  // (a fetch body, snapshot names), approval notes — passes the vault's secret mask first (threat T15), so a password,
  // card number or one-time code a page happened to show never reaches the brain verbatim.
  async function runCode(call: ToolCall): Promise<ToolResult> {
    const result = await runCodeRaw(call)
    return { ...result, content: maskSecretsInText(result.content) }
  }

  async function runCodeRaw(call: ToolCall): Promise<ToolResult> {
    const source = fieldOf(call.args, 'code')
    if (source === undefined) {
      return { id: call.id, content: 'code tool needs a { code: string } argument.', isError: true }
    }
    const pending: ApprovalOutcome[] = []
    pendingByCall.set(call.id, pending)
    const trace: CodeRun = {
      id: call.id,
      code: source,
      ok: false,
      startedAt: Date.now(),
      ms: 0,
      acts: 0,
      refs: {},
      risky: [],
      ...(pageUrl !== undefined ? { urlBefore: pageUrl } : {}),
    }
    traceByCall.set(call.id, trace)
    codeRuns.push(trace)
    let result: SandboxResult
    try {
      if (preludePending !== undefined) {
        const script = preludePending
        preludePending = undefined
        const boot = await sandbox.run(script, { id: call.id })
        if (!boot.ok) notices.push(`skill functions failed to load: ${boot.error ?? 'unknown error'}`)
      }
      result = await sandbox.run(source, { id: call.id })
    } finally {
      pendingByCall.delete(call.id)
      traceByCall.delete(call.id)
      trace.ms = Date.now() - trace.startedAt
      if (pageUrl !== undefined) trace.urlAfter = pageUrl
    }
    trace.ok = result.ok && pending.length === 0
    if (pending.length > 0) {
      return { id: call.id, content: describeApprovals(pending) }
    }
    return { id: call.id, ...formatSandboxResult(result) }
  }

  return {
    handle,
    gateDecisions,
    approvals,
    notices,
    get consumedApprovals(): string[] {
      return [...consumed]
    },
    codeRuns,
    dispose(): void {
      sandbox.dispose()
    },
  }
}

function describeApprovals(pending: ApprovalOutcome[]): string {
  return pending
    .map((a) => {
      const amount = a.amountKrw !== undefined ? ` (${a.amountKrw.toLocaleString('en-US')} KRW)` : ''
      if (a.status === 'blocked') {
        return `Blocked: "${a.label}"${amount} is over a hard limit (${a.reason}).`
      }
      if (a.reason.startsWith('mismatch: ')) {
        return `Refused: "${a.label}"${amount} no longer matches the action approved on the phone (${a.reason.slice(10)}). It did not run; a new approval was requested for the action as it is now.`
      }
      return `Needs the user's approval on their phone: "${a.label}"${amount} [${a.reason}]. It did not run; once signed it can proceed.`
    })
    .join('\n')
}

function formatSandboxResult(result: SandboxResult): { content: string; isError?: boolean } {
  if (!result.ok) return { content: `Error: ${result.error ?? 'unknown error'}`, isError: true }
  const parts: string[] = []
  if (result.printed.length > 0) parts.push(result.printed.join('\n'))
  if (result.value !== undefined) {
    parts.push(typeof result.value === 'string' ? result.value : stringify(result.value))
  }
  if (result.images.length > 0) parts.push(`[${result.images.length} image reference(s)]`)
  return { content: parts.length > 0 ? parts.join('\n') : '(no output)' }
}

/** Wrap the host bridges so the runtime can observe page and PC snapshots (for gate refinement). */
function wrapBridges(
  bridges: HostBridges,
  onSnapshot: (s: PageSnapshot) => void,
  onPcSnapshot: (s: PcSnapshot) => void,
  onGoto: (url: string) => void,
  onType: (ref: string, text: string) => void,
): HostBridges {
  return {
    ...bridges,
    pc: {
      ...bridges.pc,
      async snapshot(): Promise<PcSnapshot> {
        const snapshot = await bridges.pc.snapshot()
        onPcSnapshot(snapshot)
        return snapshot
      },
    },
    page: {
      ...bridges.page,
      async goto(url: string): Promise<void> {
        const r = await bridges.page.goto(url)
        onGoto(url)
        return r
      },
      async snapshot(): Promise<PageSnapshot> {
        const snapshot = await bridges.page.snapshot()
        onSnapshot(snapshot)
        return snapshot
      },
      async type(ref: string, text: string): Promise<void> {
        const r = await bridges.page.type(ref, text)
        onType(ref, text)
        return r
      },
    },
  }
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

function fieldOf(args: unknown, key: string): string | undefined {
  if (args && typeof args === 'object' && key in args) {
    const value = (args as Record<string, unknown>)[key]
    if (typeof value === 'string') return value
    if (value !== undefined) return stringify(value)
  }
  return undefined
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
