// Context management (ADR 0050): keep a long turn inside the model's window without losing what matters.
//
// Before each round (the transformContext hook):
//   1. Images already sent once are dropped from their message (a screenshot is read once; later rounds keep a note).
//   2. When the request would pass ~85% of the context window, tool outputs older than the last ~20K tokens are
//      replaced by "[tool output (N chars) cleared — re-run if needed]". Results can be fetched again; the note says so.
//   3. If that is not enough, everything older than the last ~20K tokens is summarized by a small model into one
//      message (the person's request, what was found, what was decided, what is left). Without a summarizer, or if it
//      fails, the older part is dropped with a note instead, so the turn never fails on length.
// Clearing waits for the threshold on purpose: changing old messages every round would also break the cached prefix.

import type { LoopHooks, Message } from './hooks.js'

export const DEFAULT_THRESHOLD = 0.85
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000
/** Tool outputs shorter than this stay even when old: clearing them saves little and loses a fact. */
export const DEFAULT_MIN_TOOL_CHARS = 300

export function clearedNote(chars: number): string {
  return `[tool output (${chars} chars) cleared — re-run if needed]`
}

/** Rough token estimate without a tokenizer: ~4 chars per token for ASCII, ~1.5 for Hangul and other scripts. */
export function estimateTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 4 + other / 1.5)
}

/** A message's estimated tokens, with a flat cost per image. */
export function messageTokens(m: Message): number {
  return estimateTokens(m.content) + 4 + (m.images?.length ?? 0) * 1_600
}

export function totalTokens(messages: readonly Message[]): number {
  return messages.reduce((n, m) => n + messageTokens(m), 0)
}

/** The index where the recent window starts: the last messages up to `keepTokens`, always at least the last one. */
export function recentStart(messages: readonly Message[], keepTokens: number): number {
  let used = 0
  let i = messages.length
  while (i > 0) {
    const t = messageTokens(messages[i - 1] as Message)
    if (i < messages.length && used + t > keepTokens) break
    used += t
    i--
  }
  return i
}

/** Replace long tool outputs before `before` with the cleared note. Returns a new list; untouched messages are kept. */
export function clearToolOutputs(messages: readonly Message[], before: number, minChars: number): Message[] {
  return messages.map((m, i) => {
    if (
      i >= before ||
      m.role !== 'tool' ||
      m.content.length < minChars ||
      m.content.startsWith('[tool output (')
    )
      return m
    return { ...m, content: clearedNote(m.content.length) }
  })
}

function stripImages(m: Message): Message {
  const n = m.images?.length ?? 0
  const { images: _drop, ...rest } = m
  return { ...rest, content: `${m.content}\n[${n} image(s) shown earlier, dropped after sending]` }
}

/** Plain-text rendering of messages for the summarizer. */
export function renderForSummary(messages: readonly Message[]): string {
  const label = { user: 'Person', assistant: 'Dool2', tool: 'Tool result' } as const
  return messages.map((m) => `${label[m.role]}: ${m.content}`).join('\n\n')
}

/** The instruction the small summarizer model gets. Model-facing, not user copy. */
export const SUMMARY_INSTRUCTIONS = `Summarize the earlier part of a working session between a person and their assistant, so the assistant can continue without it.
Keep, in short bullet points: what the person asked for and any constraints they gave; facts found (with numbers, names, dates, links and where each came from); what was decided or already done; what is still left or blocked.
Drop greetings, repeated attempts and raw page dumps. Write in the language of the conversation. No preamble.`

export interface CompactionInfo {
  /** `cleared`: only old tool outputs were cleared. `summarized`/`dropped`: the older part was replaced. */
  mode: 'cleared' | 'summarized' | 'dropped'
  beforeTokens: number
  afterTokens: number
  /** Messages folded into the summary (or dropped). 0 for `cleared`. */
  folded: number
}

export interface ContextOptions {
  /** The model's context window in tokens (from the model profile). */
  contextWindow: number
  /** Fraction of the window at which compaction starts. Default 0.85. */
  threshold?: number
  /** Tokens of the latest messages always kept verbatim. Default 20K. */
  keepRecentTokens?: number
  /** Tokens the request carries besides messages (system prompt, tool schemas). Counted against the window. */
  fixedTokens?: number
  minToolChars?: number
  /** Summarize older messages with a small model. Absent → the older part is dropped with a note. */
  summarize?: (text: string, signal: AbortSignal) => Promise<string>
  /** Told whenever compaction changed the messages (for the activity log). */
  onCompact?: (info: CompactionInfo) => void
}

/** The context-management hooks. Install once per turn. */
export function contextHooks(opts: ContextOptions): LoopHooks {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD
  const keep = opts.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS
  const minChars = opts.minToolChars ?? DEFAULT_MIN_TOOL_CHARS
  const sent = new WeakSet<Message>()

  return {
    async transformContext(messages, ctx) {
      let out = messages.map((m) => (m.images?.length && sent.has(m) ? stripImages(m) : m))
      const budget = opts.contextWindow * threshold - (opts.fixedTokens ?? 0)
      const beforeTokens = totalTokens(out)
      if (beforeTokens <= budget) return out

      const start = recentStart(out, keep)
      out = clearToolOutputs(out, start, minChars)
      const afterClear = totalTokens(out)
      if (afterClear <= budget || start === 0) {
        opts.onCompact?.({ mode: 'cleared', beforeTokens, afterTokens: afterClear, folded: 0 })
        return out
      }

      const older = out.slice(0, start)
      const recent = out.slice(start)
      let summary: string | undefined
      if (opts.summarize) {
        try {
          summary = (await opts.summarize(renderForSummary(older), ctx.signal)).trim() || undefined
        } catch {
          summary = undefined
        }
      }
      const request = `The person's request for this turn: ${ctx.request}`
      const head: Message = summary
        ? {
            role: 'user',
            content: `[Summary of the earlier part of this conversation]\n${summary}\n\n${request}`,
          }
        : {
            role: 'user',
            content: `[${older.length} earlier messages were dropped to fit the context window]\n\n${request}`,
          }
      const result = [head, ...recent]
      opts.onCompact?.({
        mode: summary ? 'summarized' : 'dropped',
        beforeTokens,
        afterTokens: totalTokens(result),
        folded: older.length,
      })
      return result
    },
    prepareRequest(input) {
      // Everything in this request is now "sent": its images are dropped from the next round on.
      for (const m of input.messages) sent.add(m)
      return input
    },
  }
}
