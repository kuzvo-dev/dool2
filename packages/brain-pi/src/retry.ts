// When to try a provider request again, and how to read a refusal.
//
// - A 5xx (or 529 overloaded) and a network error where fetch itself throws are transient: retry with exponential
//   backoff, but never sooner than the provider's own `Retry-After` (or `retry-after-ms`). If the provider asks for a
//   longer wait than `maxRetryAfterMs`, give up at once instead of hanging the turn.
// - A 429 is the user's own rate limit or quota. Retrying it only spends the key and makes the user wait in silence, so
//   it is retried only when the provider names a short wait (≤ `maxRetryAfterMs`) and the body does not say the quota
//   or credit is gone. Everything else comes back at once so the brain can tell the user what happened.
// - Auth (401/403) and other 4xx are never retried.
// The sleep and the clock are injectable so tests stay instant.

import type { TurnErrorReason } from '@dool2/core'
import type { ProviderRequest, RetryOptions } from './types.js'

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The wait a response asks for, in ms: `retry-after-ms`, else `Retry-After` as seconds or an HTTP date. Undefined when
 * absent or unreadable.
 */
export function retryAfterMs(headers: Headers, now: number = Date.now()): number | undefined {
  const ms = headers.get('retry-after-ms')
  if (ms && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.max(0, Math.round(Number(ms)))
  const v = headers.get('retry-after')?.trim()
  if (!v) return undefined
  if (/^\d+(\.\d+)?$/.test(v)) return Math.max(0, Math.round(Number(v) * 1000))
  const at = Date.parse(v)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

/** Body text that means the key's quota or credit is used up (not a short burst limit). */
const QUOTA_RE = /insufficient_quota|exceeded your current quota|billing|credit balance|out of credits?/i

/** Read (a clone of) a failed response's body, bounded, without consuming the original. */
async function bodyText(res: Response): Promise<string> {
  try {
    return (await res.clone().text()).slice(0, 4096)
  } catch {
    return ''
  }
}

/** Why a failed response failed, for the user: rate limit, quota, auth, or a provider error. */
export async function classifyFailure(res: Response): Promise<TurnErrorReason> {
  if (res.status === 401 || res.status === 403) return 'auth'
  if (res.status === 402) return 'quota'
  if (res.status === 429) return QUOTA_RE.test(await bodyText(res)) ? 'quota' : 'rate_limit'
  // Some providers refuse an empty balance with a 400 rather than a 429.
  if (res.status === 400 && QUOTA_RE.test(await bodyText(res))) return 'quota'
  return 'provider'
}

export async function fetchWithRetry(
  fetchImpl: typeof fetch,
  req: ProviderRequest,
  signal: AbortSignal,
  options: RetryOptions = {},
): Promise<Response> {
  const retries = options.retries ?? 2
  const baseDelayMs = options.baseDelayMs ?? 250
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 10_000
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now

  let attempt = 0
  for (;;) {
    let wait = baseDelayMs * 2 ** attempt
    try {
      const res = await fetchImpl(req.url, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        signal,
      })
      if (res.ok || !isRetryableStatus(res.status) || attempt >= retries) return res
      const asked = retryAfterMs(res.headers, now())
      if (res.status === 429) {
        // Only a short, named wait on a burst limit is worth retrying; quota and open-ended limits go to the user now.
        if (asked === undefined || asked > maxRetryAfterMs) return res
        if ((await classifyFailure(res)) !== 'rate_limit') return res
      }
      if (asked !== undefined) {
        if (asked > maxRetryAfterMs) return res
        wait = Math.max(wait, asked)
      }
      // Drain the failed body before retrying so the connection can be reused.
      await res.body?.cancel().catch(() => {})
    } catch (err) {
      if (signal.aborted || attempt >= retries) throw err
    }
    await sleep(wait)
    attempt++
  }
}
