// Map `codex app-server` notifications of one turn to the shared TurnEvent shape. Field names follow the app-server
// v2 protocol of Codex 0.172.0 (`codex app-server generate-ts`): `item/started` / `item/completed` carry a ThreadItem,
// `item/agentMessage/delta` streams text, `item/reasoning/summaryTextDelta` streams the reasoning summary,
// `thread/tokenUsage/updated` reports each model request, `turn/completed` ends the turn with its status.
//
// Policy (ADR 0003): Dool2 acts only through its own gated MCP tools. The item types are an allow-list: a reply, its
// reasoning, the plan, a compaction, the user's own message and a call to Dool2's MCP server. Any other item (the
// built-in shell, file patch, web search, image viewer or generator, a dynamic tool, a sub-agent, a hook, a review)
// or a call to another MCP server is a policy violation: it is reported and the turn ends with stop 'error' (the
// session then ends the program). Work on another thread of the same program is a sub-agent's and ends it too.

import { DOOL2_MCP_SERVER_NAME } from '@dool2/brain-cli-util'
import type { TokenUsage, ToolName, TurnErrorReason, TurnEvent } from '@dool2/core'
import type { CodexPolicyViolation } from './parse.js'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/** Item types that carry no hand of Codex's own. `mcpToolCall` is allowed only on Dool2's server. */
const ALLOWED_ITEMS = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'plan',
  'contextCompaction',
  'mcpToolCall',
])

/** What one notification meant for the turn. */
export interface MapStep {
  events: TurnEvent[]
  /** The turn is over (its turn_end is in `events`). */
  done?: boolean
  /** A policy violation: end the program, not just the turn. */
  violation?: boolean
}

/** Why a turn failed, from the protocol's `codexErrorInfo` (a string or a one-key object). */
export function errorReason(info: unknown, message = ''): TurnErrorReason {
  const key = typeof info === 'string' ? info : isObj(info) ? (Object.keys(info)[0] ?? '') : ''
  const status = isObj(info)
    ? Object.values(info).find((v): v is Json => isObj(v) && typeof v.httpStatusCode === 'number')
        ?.httpStatusCode
    : undefined
  if (key === 'usageLimitExceeded' || /SpendLimitExceeded$/.test(key) || key === 'sessionBudgetExceeded')
    return 'quota'
  if (key === 'rateLimitExceeded' || status === 429) return 'rate_limit'
  if (key === 'unauthorized' || status === 401 || /\b401\b|unauthorized/i.test(message)) return 'auth'
  if (/^(httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected)$/.test(key))
    return 'network'
  return 'provider'
}

/** Token counts of one model request (`tokenUsage.last`). Codex counts cached tokens inside `inputTokens`. */
export function usageOf(last: unknown): TokenUsage | undefined {
  if (!isObj(last)) return undefined
  const n = (k: string): number => (typeof last[k] === 'number' ? (last[k] as number) : 0)
  const cacheRead = n('cachedInputTokens')
  const cacheWrite = n('cacheWriteInputTokens')
  const input = Math.max(0, n('inputTokens') - cacheRead - cacheWrite)
  const output = n('outputTokens')
  if (input + output + cacheRead + cacheWrite === 0) return undefined
  return {
    input,
    output,
    ...(cacheRead ? { cacheRead } : {}),
    ...(cacheWrite ? { cacheWrite } : {}),
  }
}

export class CodexAppMapper {
  /** Item ids whose text came as deltas (their item/completed then carries nothing new). */
  readonly #streamed = new Set<string>()
  readonly #toolCalls = new Set<string>()
  #wroteText = false
  #lastTextItem: string | undefined
  #reason: TurnErrorReason | undefined

  constructor(
    private readonly threadId: string,
    private readonly onViolation: (v: CodexPolicyViolation) => void,
  ) {}

  /** Whether the turn produced its first visible output with this notification (for the first_token metric). */
  static isFirstOutput(method: string, params: Json): boolean {
    if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta') return true
    if (method !== 'item/started' || !isObj(params.item)) return false
    const t = params.item.type
    return t === 'agentMessage' || t === 'reasoning' || t === 'mcpToolCall'
  }

  map(method: string, params: Json): MapStep {
    if (typeof params.threadId === 'string' && params.threadId !== this.threadId) {
      // Work on another thread of this program is a sub-agent's (it never reaches Dool2's work log).
      return method.startsWith('item/') ? this.#violation({ event: 'otherThread' }) : { events: [] }
    }
    switch (method) {
      case 'item/agentMessage/delta':
        return { events: this.#text(params.itemId, params.delta, true) }
      case 'item/reasoning/summaryTextDelta':
        if (typeof params.itemId === 'string') this.#streamed.add(params.itemId)
        return { events: thinking(params.delta) }
      case 'item/started':
      case 'item/completed':
        return this.#item(params.item, method === 'item/completed')
      case 'thread/tokenUsage/updated': {
        const usage = isObj(params.tokenUsage) ? usageOf(params.tokenUsage.last) : undefined
        return { events: usage ? [{ kind: 'usage', usage }] : [] }
      }
      case 'error': {
        if (params.willRetry === true) return { events: [] }
        const err = isObj(params.error) ? params.error : {}
        this.#reason = errorReason(err.codexErrorInfo, typeof err.message === 'string' ? err.message : '')
        return { events: [] }
      }
      case 'turn/completed':
        return this.#completed(params.turn)
      default:
        return { events: [] }
    }
  }

  #item(item: unknown, completed: boolean): MapStep {
    if (!isObj(item) || typeof item.type !== 'string') return { events: [] }
    const type = item.type
    const id = typeof item.id === 'string' ? item.id : ''
    if (!ALLOWED_ITEMS.has(type)) return this.#violation({ event: type })
    if (type === 'mcpToolCall') {
      const server = typeof item.server === 'string' ? item.server : ''
      if (server !== DOOL2_MCP_SERVER_NAME) return this.#violation({ event: type, server })
      if (this.#toolCalls.has(id)) return { events: [] }
      this.#toolCalls.add(id)
      return {
        events: [
          {
            kind: 'tool_call',
            call: {
              id,
              name: (typeof item.tool === 'string' ? item.tool : 'code') as ToolName,
              args: 'arguments' in item ? item.arguments : {},
            },
            // Codex already ran it through Dool2's MCP server (sandbox + gate): record only.
            serviced: true,
          },
        ],
      }
    }
    if (!completed || this.#streamed.has(id)) return { events: [] }
    if (type === 'agentMessage') return { events: this.#text(id, item.text, false) }
    if (type === 'reasoning') {
      const summary = Array.isArray(item.summary) ? item.summary.filter((s) => typeof s === 'string') : []
      return { events: thinking(summary.join('\n')) }
    }
    return { events: [] }
  }

  #text(itemId: unknown, text: unknown, delta: boolean): TurnEvent[] {
    if (typeof text !== 'string' || !text) return []
    const id = typeof itemId === 'string' ? itemId : ''
    if (delta) this.#streamed.add(id)
    // Separate two replies of one turn (before and after a tool call) the way a person would read them.
    const gap = this.#wroteText && id !== this.#lastTextItem ? '\n\n' : ''
    this.#wroteText = true
    this.#lastTextItem = id
    return [{ kind: 'text', text: gap + text }]
  }

  #completed(turn: unknown): MapStep {
    const t = isObj(turn) ? turn : {}
    if (t.status === 'completed') return end('done')
    if (t.status === 'interrupted') return end('aborted')
    const err = isObj(t.error) ? t.error : undefined
    const reason = err
      ? errorReason(err.codexErrorInfo, typeof err.message === 'string' ? err.message : '')
      : this.#reason
    return end('error', reason)
  }

  #violation(v: CodexPolicyViolation): MapStep {
    try {
      this.onViolation(v)
    } catch {}
    return { ...end('error'), violation: true }
  }
}

function thinking(v: unknown): TurnEvent[] {
  return typeof v === 'string' && v ? [{ kind: 'thinking', text: v }] : []
}

function end(stop: 'done' | 'error' | 'aborted', reason?: TurnErrorReason): MapStep {
  return { done: true, events: [{ kind: 'turn_end', stop, ...(reason ? { reason } : {}) }] }
}
