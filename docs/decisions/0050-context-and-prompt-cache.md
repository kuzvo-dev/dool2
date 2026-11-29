# 0050. Context management and a cached stable prefix in the v2 engine

- Status: Accepted
- Date: 2026-11-29
- Related: [0036 cache-aware segments](0036-cache-aware-segments.md), [0037 model profiles](0037-model-profiles.md),
  [0032 pinned instructions](0032-pinned-instructions.md), [0049 hook-based turn loop](0049-hook-based-turn-loop.md)

## Context

A v2 turn sent the whole transcript every round, with every page dump and screenshot it ever read. A long task
(twenty page reads) grew until the model's window ran out, and nothing told the provider which part of the prompt
stays the same, so every round paid full price for the persona, the rules and the tool schemas again. v1 measured
(0036) that a cache hit makes a long turn both cheaper and faster, and that the cache cliff is sharp; v2 had no way to
see its hit rate at all.

## Decision

1. **Compaction as a `transformContext` hook** (`packages/engine/src/context.ts`), on by default:
   - Images are dropped from a message once it was sent (a note stays in its place).
   - At ~85% of the model's window (from the profile table in `models.ts`), tool outputs older than the last ~20K
     tokens become `[tool output (N chars) cleared — re-run if needed]`. Short outputs (facts) stay.
   - If that is not enough, everything older than the last ~20K tokens is folded into one summary by a small model
     (the summarizer is injected; ADR 0051 routes it to the small model). The summary keeps the request, facts with
     their sources, decisions and what is left, and the turn's request is restated under it. Without a summarizer, or
     when it fails, the older part is dropped with a note, so a turn never fails on length.
   - Clearing waits for the threshold: rewriting old messages every round would break the cached prefix.
2. **A stable, cacheable prefix.** The system prompt is assembled as parts: base rules (and, later, the persona) plus
   pinned instructions first, marked cacheable; the skills matched for this tab and message after it (since
   [ADR 0059](0059-skill-notes-ride-with-the-message.md) they ride with the message instead). The API brain
   puts `cache_control` at the end of that prefix (tools + system are cached together) and on the last message, so the
   next round of a turn reads the conversation so far from the cache.
3. **Measure it.** Brains report usage (`usage` event: input, output, cache read, cache write) — the API brain from
   the stream, Claude Code from its `result` line. The engine records per request `cacheHitRate` and, below 50%, a
   `missCause` (`first-request`, `prefix-changed`, `expired`, `below-minimum`, `not-reported`, `unknown`), in the
   transcript (`usage` items, streamed by agentd) and `TurnResult.usage`. Agentd keeps one tracker per session so a
   cold first request is told apart from a broken prefix.

## Why

- Clearing tool output first loses the least: a page can be read again, and the note says so. Summaries only when
  needed, because they cost a model call and lose detail.
- Keeping the last ~20K tokens verbatim keeps what the model is working on exact.
- A miss cause per request turns "the cache seems worse" into a number and a reason, and catches a change that
  accidentally puts something volatile into the prefix.
- Other options: a sliding window that drops old messages (loses the request and early facts), or summarizing every
  N rounds (pays for summaries a short turn never needs).

## Consequences

- Token counts are estimated (about 4 ASCII characters or 1.5 Hangul characters per token) until a brain reports
  real usage; the threshold leaves room for the error.
- Revisit the threshold and the kept window when the usage records show compaction too early or too late, and the
  prefix when `prefix-changed` shows up between requests of one segment.
