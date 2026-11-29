// createPiBrain: a real brain that drives an LLM over an API key (the pi fork / API-key path). It maps a TurnInput
// to one provider request, streams the response, and converts the deltas into the shared TurnEvent shape. It keeps
// one turn per run: when the model calls a tool it yields the tool_call and ends with stop 'tool'; the daemon runs
// the tool, appends the result to the transcript, and calls run() again. The key stays in this adapter and is never
// logged. This is NOT the official-CLI path — no claude-cli user agent, no Claude Code client id.

import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnErrorReason, TurnEvent, TurnInput } from '@dool2/core'
import { TOOLS } from '@dool2/core'
import { piErrorText } from './locales/errors.js'
import { anthropicProvider } from './providers/anthropic.js'
import { openaiProvider } from './providers/openai.js'
import { classifyFailure, fetchWithRetry, retryAfterMs } from './retry.js'
import { parseSSE } from './sse.js'
import type { PiBrainOptions, Provider } from './types.js'

function pickProvider(name: PiBrainOptions['provider']): Provider {
  return name === 'openai' ? openaiProvider : anthropicProvider
}

/**
 * End a turn in error. For a cause the user can act on (rate limit, quota, key), first say so in a short note in the
 * user's language, so they hear it at once instead of waiting on silent retries.
 */
function failTurn(reason: TurnErrorReason, lang: 'ko' | 'en', retryAfterSec?: number): TurnEvent[] {
  const copy = piErrorText[lang]
  const note =
    reason === 'rate_limit'
      ? copy.rateLimit(retryAfterSec)
      : reason === 'quota'
        ? copy.quota
        : reason === 'auth'
          ? copy.auth
          : undefined
  return [
    ...(note ? [{ kind: 'text', text: note } as const] : []),
    { kind: 'turn_end', stop: 'error', reason },
  ]
}

export function createPiBrain(opts: PiBrainOptions): Brain {
  const provider = pickProvider(opts.provider)
  const fetchImpl = opts.fetch ?? globalThis.fetch
  const baseUrl = opts.baseUrl ?? provider.defaultBaseUrl
  const tools = opts.tools ?? TOOLS
  const maxTokens = opts.maxTokens ?? 4096
  const lang = opts.lang ?? 'ko'

  return {
    id: 'pi',
    label: 'Pi (API key)',
    // Each request stands alone; a sub-agent still gets an instance of its own (ADR 0072).
    subAgent: () => createPiBrain(opts),

    async ready(): Promise<boolean> {
      // Offline-safe: a present, non-empty key is enough. No network probe, so startup never blocks or spends quota.
      return Boolean(opts.apiKey?.trim())
    },

    async *run(input: TurnInput, _handle: RunHandle): AsyncIterable<TurnEvent> {
      const controller = new AbortController()
      try {
        const req = provider.buildRequest({
          input,
          model: opts.model,
          tools,
          baseUrl,
          apiKey: opts.apiKey,
          maxTokens,
        })
        let res: Response
        try {
          res = await fetchWithRetry(fetchImpl, req, controller.signal, opts.retry)
        } catch {
          // Network error after the retries are spent.
          yield { kind: 'turn_end', stop: 'error', reason: 'network' }
          return
        }
        if (!res.ok || !res.body) {
          // Rate limit / quota / auth and other non-retryable statuses land here, as do exhausted retries.
          const reason = res.ok ? 'provider' : await classifyFailure(res)
          const wait = retryAfterMs(res.headers)
          await res.body?.cancel().catch(() => {})
          yield* failTurn(reason, lang, wait !== undefined ? Math.ceil(wait / 1000) : undefined)
          return
        }
        for await (const ev of provider.parseStream(parseSSE(res.body))) {
          // A refusal that arrives inside the stream (e.g. a rate-limit error event) is told to the user the same way.
          if (ev.kind === 'turn_end' && ev.stop === 'error' && ev.reason) yield* failTurn(ev.reason, lang)
          else yield ev
        }
      } catch {
        yield { kind: 'turn_end', stop: 'error' }
      } finally {
        // If the consumer stopped early (e.g. the daemon called handle.abort and broke the loop), cancel the fetch.
        controller.abort()
      }
    },
  }
}
