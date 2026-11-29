// Prompt-cache accounting (ADR 0050): per request, how much of the prompt came from the provider's cache, and when
// little did, the likely cause. Recorded per round in the transcript (`usage` items) so the activity log shows
// cacheHitRate / missCause and a change that breaks the cached prefix shows up as `prefix-changed`.

import { createHash } from 'node:crypto'
import type { TokenUsage, TurnInput } from '@dool2/core'

export type MissCause =
  /** The brain did not report usage, so nothing is known. */
  | 'not-reported'
  /** The first request with this prefix in this session: the cache is being written. */
  | 'first-request'
  /** The stable prefix (persona, rules, pinned instructions) changed since the last request. */
  | 'prefix-changed'
  /** Longer than the cache life since the last request. */
  | 'expired'
  /** The prompt is below the provider's minimum cacheable length. */
  | 'below-minimum'
  /** None of the above explains it. */
  | 'unknown'

export interface CacheRecord {
  cacheHitRate: number
  missCause?: MissCause
  prefixHash: string
}

/** Below this hit rate a request counts as a miss and gets a cause. */
export const MISS_BELOW = 0.5
/** The provider's minimum cacheable prompt (Anthropic: 1024 tokens on most models). */
export const MIN_CACHEABLE_TOKENS = 1_024

/** The hash of the request's stable prefix: the cacheable system parts, or the whole system prompt. */
export function prefixHash(input: TurnInput): string {
  const parts = input.systemParts
  let prefix = input.system
  if (parts?.some((p) => p.cacheable)) {
    const last = parts.map((p) => p.cacheable === true).lastIndexOf(true)
    prefix = parts
      .slice(0, last + 1)
      .map((p) => p.text)
      .join('\n\n')
  }
  return createHash('sha256').update(prefix).digest('hex').slice(0, 16)
}

export function hitRate(u: TokenUsage): number {
  const read = u.cacheRead ?? 0
  const total = u.input + read + (u.cacheWrite ?? 0)
  return total > 0 ? read / total : 0
}

/**
 * Tracks the prefix and time of the last request, across turns when the daemon keeps one per session, so a cold
 * first round of a new turn is told apart from a broken prefix.
 */
export class CacheTracker {
  #lastPrefix: string | undefined
  #lastAt: number | undefined
  readonly #ttlMs: number
  readonly #now: () => number

  /** `ttlMs`: the cache life to assume (5 minutes for the API's default cache; the CLIs write 1-hour entries). */
  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.#ttlMs = opts.ttlMs ?? 5 * 60_000
    this.#now = opts.now ?? Date.now
  }

  record(input: TurnInput, usage: TokenUsage | undefined): CacheRecord {
    const hash = prefixHash(input)
    const now = this.#now()
    const prev = this.#lastPrefix
    const prevAt = this.#lastAt
    this.#lastPrefix = hash
    this.#lastAt = now
    if (!usage) return { cacheHitRate: 0, missCause: 'not-reported', prefixHash: hash }
    const rate = hitRate(usage)
    if (rate >= MISS_BELOW) return { cacheHitRate: rate, prefixHash: hash }
    const promptTokens = usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
    let cause: MissCause = 'unknown'
    if (promptTokens < MIN_CACHEABLE_TOKENS) cause = 'below-minimum'
    else if (prev === undefined) cause = 'first-request'
    else if (prev !== hash) cause = 'prefix-changed'
    else if (prevAt !== undefined && now - prevAt > this.#ttlMs) cause = 'expired'
    return { cacheHitRate: rate, missCause: cause, prefixHash: hash }
  }
}
