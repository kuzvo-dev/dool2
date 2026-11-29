// The task contract and the finish check (ADR 0052), rebuilt for v2 from v1's measured design (v1 ADR 0027, 0038):
//
//   1. Contract: at turn start a small-model side job turns the request into {goal, done_when[], needs_person[],
//      risky}. It runs alongside the first round, so it adds no wait before Dool2 starts.
//   2. Finish check (finishTurn hook): when the brain says it is done after using tools (or its answer has numbers), a
//      small-model judge compares the answer and the tool evidence with done_when. Missing items send the turn back
//      to work with "Remaining: …" and the stuck ladder (another route before the person), at most 3 times; the same
//      missing items twice in a row end it (the answer then says honestly what is blocked).
//   3. Numbers: a number in the final answer that appears in no tool result and no message from the person is
//      unsourced and triggers a re-check, even when the judge is satisfied.
//   4. Ask budget (beforeToolCall on `ask`): asking the person is for needs_person items, approval of money / contact /
//      delete, identity checks and CAPTCHAs. Other questions get a result that says where Dool2 could find the answer
//      itself; asking again with a reason goes through.
// The check never makes Dool2 pay or send anything: approvals stay with the gate. It is skipped while an approval or
// a question waits on the person.

import type { ToolCall, ToolResult } from '@dool2/core'
import { askItemsFrom } from '@dool2/core'
import type { FinishContext, LoopHooks } from './hooks.js'
import { parseJsonObject, type SideJobs } from './side-jobs.js'

export interface TaskContract {
  goal: string
  done_when: string[]
  needs_person: string[]
  risky: boolean
}

export interface FinishVerdict {
  /** pass: done. continue: sent back with `missing`. skip: not checked (why in `reason`). stuck: same gap twice. */
  outcome: 'pass' | 'continue' | 'skip' | 'stuck'
  reason?: string
  missing: string[]
  unsourced: string[]
  continues: number
}

export const MAX_CONTINUES = 3

/** Reasons the `ask` tool accepts without a needs_person item (model-facing enum values). */
export const ASK_REASONS = ['needs_person', 'approval', 'identity', 'captcha'] as const

export const CONTRACT_INSTRUCTIONS = `Turn a person's request to their assistant into a short task contract. Reply with one JSON object only:
{"goal": string, "done_when": string[], "needs_person": string[], "risky": boolean}
- goal: the outcome the person wants, in one line.
- done_when: 1-4 concrete, checkable conditions on the final answer or the world (e.g. "a booking confirmation number is shown", "three prices with their sources are listed").
- needs_person: only things truly no one but the person can give: a choice between options they must make, a fact only they know that cannot be found in their accounts, mail, memory or files. Usually empty.
- risky: true when the task spends money, contacts someone, deletes something or signs/submits on the person's behalf.
Write the strings in the language of the request.`

export const JUDGE_INSTRUCTIONS = `You check whether an assistant really finished a task before it reports back. You see the request, the task contract, the assistant's final answer and the tool results it got. Reply with one JSON object only:
{"done": boolean, "missing": string[], "why": string}
- done is true only when every done_when condition is met by the answer AND backed by the tool results (or the person's own words). A claim that something happened without a tool result showing it is not done.
- Handing the work to the person is acceptable only for: approving a payment, contact or deletion; an identity check or CAPTCHA; a needs_person item. Otherwise "please do it yourself / call them" is not done.
- missing: what is still left, each as a short concrete item. Empty when done.`

/** The ladder of routes to try before the person, sent with every "remaining" note. Model-facing. */
export const STUCK_LADDER =
  'If the way you tried is blocked, take the next route instead of repeating it: the data path (the site or app API with the session) → a skill or service tool → the screen itself (read and press like a person) → another site or route to the same result → the PC hands → the person, only last and only for what truly needs them. When finished, give the result once.'

export function remainingNote(missing: string[]): string {
  return `[Finish check] Remaining before this is done:\n${missing.map((m) => `- ${m}`).join('\n')}\n${STUCK_LADDER}`
}

/** Numbers worth sourcing: two or more digits (prices, counts, times, codes), not list markers. */
export function numbersIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = m[0].replace(/,/g, '').replace(/\.$/, '')
    if (n.replace(/\D/g, '').length >= 2) out.add(n)
  }
  return [...out]
}

/** The numbers of `answer` that appear in none of the sources (tool results and the person's messages). */
export function unsourcedNumbers(answer: string, sources: string[]): string[] {
  const hay = sources.join('\n').replace(/,/g, '')
  return numbersIn(answer).filter((n) => !hay.includes(n))
}

export function fallbackContract(request: string): TaskContract {
  return { goal: request, done_when: [], needs_person: [], risky: false }
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
}

/** Ask the small model for the contract; any failure falls back to the request itself as the goal. */
export async function makeContract(
  jobs: SideJobs,
  request: string,
  signal?: AbortSignal,
): Promise<TaskContract> {
  try {
    const reply = await jobs.ask({
      role: 'judge',
      system: CONTRACT_INSTRUCTIONS,
      prompt: request,
      ...(signal ? { signal } : {}),
    })
    const o = parseJsonObject(reply)
    if (!o) return fallbackContract(request)
    return {
      goal: typeof o.goal === 'string' && o.goal.trim() ? o.goal : request,
      done_when: strings(o.done_when).slice(0, 6),
      needs_person: strings(o.needs_person).slice(0, 6),
      risky: o.risky === true,
    }
  } catch {
    return fallbackContract(request)
  }
}

const EVIDENCE_PER_RESULT = 1_500
const EVIDENCE_TOTAL = 12_000

function renderEvidence(evidence: FinishContext['evidence']): string {
  let total = 0
  const lines: string[] = []
  for (const { call, result } of evidence) {
    const args = JSON.stringify(call.args ?? {}).slice(0, 300)
    const body = result.content.slice(0, EVIDENCE_PER_RESULT)
    const line = `- ${call.name} ${args}${result.isError ? ' (error)' : ''}\n  → ${body}`
    total += line.length
    if (total > EVIDENCE_TOTAL) {
      lines.push(`- (${evidence.length - lines.length} more tool results not shown)`)
      break
    }
    lines.push(line)
  }
  return lines.join('\n')
}

export interface FinishCheckOptions {
  sideJobs: SideJobs
  /** Times the check may send a turn back. Default 3. */
  maxContinues?: number
  /** How many gated actions are waiting on the person this turn (the check waits while any is). */
  pendingApprovals?: () => number
  /** Told right before the judge runs, so the client can say it is double-checking. */
  onChecking?: () => void
  /** Every verdict, for the activity log. */
  onVerdict?: (v: FinishVerdict) => void
  /** The contract once known, for the activity log. */
  onContract?: (c: TaskContract) => void
}

/** The contract + finish check + ask budget as loop hooks. Install once per turn. */
export function finishCheckHooks(
  opts: FinishCheckOptions,
): LoopHooks & { contract(): Promise<TaskContract> } {
  const max = opts.maxContinues ?? MAX_CONTINUES
  let contract: Promise<TaskContract> | undefined
  let lastMissing = ''
  const asked = new Set<string>()
  const refusedAsks = new Set<string>()

  const ensureContract = (request: string, signal?: AbortSignal): Promise<TaskContract> => {
    if (!contract) {
      contract = makeContract(opts.sideJobs, request, signal).then((c) => {
        opts.onContract?.(c)
        return c
      })
    }
    return contract
  }

  const verdict = (v: Omit<FinishVerdict, 'continues'>, continues: number): FinishVerdict => {
    const full = { ...v, continues }
    opts.onVerdict?.(full)
    return full
  }

  return {
    contract: () => contract ?? Promise.resolve(fallbackContract('')),

    prepareNextTurn(ctx) {
      // Start the contract with the first round; it is awaited only where it is needed.
      if (ctx.round === 0) void ensureContract(ctx.request, ctx.signal)
      return undefined
    },

    async beforeToolCall(call: ToolCall, ctx) {
      if (call.name !== 'ask') return undefined
      const args = (call.args ?? {}) as { question?: unknown; reason?: unknown; questions?: unknown }
      const items = askItemsFrom('ask', call.args)
      const question =
        typeof args.question === 'string'
          ? args.question.trim()
          : items.length > 0
            ? items.map((i) => i.text).join(' / ')
            : JSON.stringify(call.args)
      // A scope permission or a draft to confirm is an approval by nature (ADR 0063).
      const reason =
        typeof args.reason === 'string'
          ? args.reason
          : items.length > 0 && items.every((i) => i.kind !== 'question')
            ? 'approval'
            : ''
      const c = await ensureContract(ctx.request, ctx.signal)
      const allowed =
        (ASK_REASONS as readonly string[]).includes(reason) ||
        c.needs_person.length > 0 ||
        asked.has(question)
      if (allowed) return undefined
      asked.add(question)
      refusedAsks.add(call.id)
      const result: ToolResult = {
        id: call.id,
        content: `Not sent to the person yet: "${question}" looks like something Dool2 can find itself. Places that often have it: memory (the memory tool), the vault's masked items, the person's connected services and accounts, their mail, the open page and pages visited before, files on the PC. If none has it and only the person can answer (a choice that is theirs, a fact no account holds), call ask again with reason "needs_person"; approvals of money, contact or deletion, identity checks and CAPTCHAs use reason "approval", "identity" or "captcha".`,
      }
      return { result }
    },

    async finishTurn(ctx) {
      const waitingOnPerson =
        (opts.pendingApprovals?.() ?? 0) > 0 ||
        ctx.evidence.some((e) => e.call.name === 'ask' && !refusedAsks.has(e.call.id))
      if (waitingOnPerson) {
        verdict({ outcome: 'skip', reason: 'waiting-on-person', missing: [], unsourced: [] }, ctx.continues)
        return undefined
      }
      const sources = [
        ...ctx.evidence.map((e) => e.result.content),
        ...ctx.messages.filter((m) => m.role === 'user' || m.role === 'tool').map((m) => m.content),
        ctx.request,
      ]
      const unsourced = unsourcedNumbers(ctx.answer, sources)
      if (ctx.evidence.length === 0 && unsourced.length === 0) {
        verdict({ outcome: 'skip', reason: 'no-work', missing: [], unsourced }, ctx.continues)
        return undefined
      }
      if (ctx.continues >= max) {
        verdict({ outcome: 'skip', reason: 'limit', missing: [], unsourced }, ctx.continues)
        return undefined
      }

      opts.onChecking?.()
      const c = await ensureContract(ctx.request, ctx.signal)
      let missing: string[] = []
      let judged = true
      try {
        const reply = await opts.sideJobs.ask({
          role: 'judge',
          system: JUDGE_INSTRUCTIONS,
          prompt: [
            `Request: ${ctx.request}`,
            `Contract: ${JSON.stringify(c)}`,
            `Final answer:\n${ctx.answer || '(no text)'}`,
            `Tool results:\n${renderEvidence(ctx.evidence) || '(none)'}`,
          ].join('\n\n'),
          signal: ctx.signal,
        })
        const o = parseJsonObject(reply)
        if (o && o.done === false) {
          missing = strings(o.missing)
          if (missing.length === 0)
            missing = [typeof o.why === 'string' && o.why ? o.why : 'the request is not met yet']
        }
        if (!o) judged = false
      } catch {
        judged = false
      }
      if (unsourced.length > 0) {
        missing.push(
          `these numbers in the answer appear in no tool result: ${unsourced.join(', ')} — check each against a source (or remove it)`,
        )
      }
      if (missing.length === 0) {
        verdict(
          {
            outcome: judged ? 'pass' : 'skip',
            ...(judged ? {} : { reason: 'judge-failed' }),
            missing,
            unsourced,
          },
          ctx.continues,
        )
        return undefined
      }
      const key = missing.join('\n')
      if (key === lastMissing) {
        verdict({ outcome: 'stuck', missing, unsourced }, ctx.continues)
        return undefined
      }
      lastMissing = key
      verdict({ outcome: 'continue', missing, unsourced }, ctx.continues)
      return { continueWith: remainingNote(missing) }
    },
  }
}
