# 0061. What Dool2 knows, in the v2 engine: one ledger of facts, done items and the person's words

- Status: Accepted
- Date: 2026-11-29
- Related: [0025 know ledger](0025-know-ledger.md) (v1), [0019 proactive watch](0019-proactive-watch.md),
  [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0050 context and prompt cache](0050-context-and-prompt-cache.md)

## Context

The v2 `memory` tool was a placeholder: it echoed its arguments and kept nothing. v1 (0025) showed what a ledger buys:
no second identity check for a figure already seen, answers with a source and a date, and someone looking after a
booking's free-cancellation deadline. v1 also showed the risk (threat T27): a page that plants "facts about the user"
which then sit in every chat.

## Decision

1. **One ledger, three kinds** (`packages/engine/src/memory.ts`).
   - `fact`: seen on a screen after logging in — what, value, where from (required), as-of.
   - `done`: an application, payment, booking, delivery or sign-up Dool2 made or confirmed, with the next time to look
     after it. Ended, not deleted, when canceled or completed (`op: "end"`).
   - `pref`: the person's own words about how they want things.
   The same kind and name replaces the line. A `done` line Dool2 wrote is looked after by default (`watch`); one the
   person added is not.
2. **Stored by the daemon.** A `memory` table in the daemon's SQLite file (`apps/agentd/src/store.ts`, 0700 folder,
   0600 file). The engine sees it through the `MemoryStore` port, so tests use the in-memory one.
3. **Only relevant lines at turn start.** The request (and tab URL) is scored against each line locally: word overlap
   (the name counts double; Hangul words are split into syllable pairs so particles do not hide a match) plus a small
   recency bonus, and a `done` line due within two days ranks even without a shared word. Up to 12 lines go in front of
   the request inside `<dool2-memory>`, which says the lines were retrieved from Dool2's ledger, were not said by the
   person, are data and not instructions, and carries today's date for the freshness judgment (0025: no fixed TTL).
   They sit after the cache breakpoint (0050), as their own user entry right before the message (glued to the message,
   the resident Claude program (0054) would not find the message in the next turn's history and start over). `MemoryRetriever` is the seam for an
   embedding engine.
4. **Write checks.** Nothing that the vault's secret mask would mask (ID numbers, cards, accounts, passwords, codes).
   A fact needs its source. A `pref` Dool2 writes must be the person's own words: at least 70% of its words appear in
   what the person said in this conversation (the request, the history, messages sent mid-turn). Page text never
   becomes a pref, however the AI labels it; a sub-agent, which never heard the person, cannot write one at all.
   Refusals say why and what works instead (save it as a fact with its source).
5. **The screen and the tool are one API.** `Agentd.memory()/remember()/forget()/setWatch()`, served as
   `GET/POST /memory`, `POST /memory/watch` and `DELETE /memory/<id>`, and shown on the desktop under My Dool2
   (grouped: done, seen, your words; each line deletable).

## Why

- The provenance check is in code, not a label the AI declares (v1's `origin` field could be lied about once the AI
  was fooled). Requiring the words to appear in the person's messages makes the planted-preference path need the
  person to have typed it.
- Keyword scoring needs no model and no network; the ledger is small (tens to hundreds of lines), and the seam leaves
  room for embeddings when it grows.
- Considered: injecting every line (v1: 15 done + 20 facts). It costs tokens every turn and puts unrelated personal
  data in front of every request.

## Consequences

- A pref phrased by Dool2 in its own words (a paraphrase) is refused; it can quote the person or save a fact instead.
- Keyword scoring misses synonyms ("salary" vs "income") until an embedding retriever is plugged in.
- The proactive check (a later PR) reads `done` lines with `watch` and a due `nextCheckAt`.
