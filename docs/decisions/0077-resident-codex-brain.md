# 0077. The Codex brain keeps one app-server thread per conversation segment

- Status: Accepted
- Date: 2026-11-29
- Related: [0054 resident Claude brain](0054-resident-claude-brain.md), [0073 prewarm](0073-brain-prewarm.md),
  [0076 sub-agent brains](0076-sub-agent-brains.md), [0003 Dool2 tools only](0003-dool2-tools-only.md), v1's
  `packages/agent-codex` (deleted in #670, on `main`)

## Context

`@dool2/brain-codex` ran one `codex exec --json` per round. Every message paid the program start, its sign-in check
and the Dool2 tool server start, a message the person typed while Dool2 worked could not reach the model until the
next round, and the stop button could only kill the process. Codex also ships `codex app-server`, a JSON-RPC protocol
over stdio (the one its editor integrations use) with a persistent thread, `turn/steer` and `turn/interrupt`. v1 ran
Codex that way.

Checked on codex-cli 0.172.0 against a local stand-in for the model (a small HTTP server answering the Responses API;
no real model call, no sign-in; `packages/brain-codex/fixtures/app-server-*.jsonl`):

- `initialize` → `thread/start` work without a sign-in; the turn's events are `item/*`, `thread/tokenUsage/updated`
  and `turn/completed` notifications (schema from `codex app-server generate-ts`).
- `turn/steer` while the model works is taken into the same turn: a `userMessage` item, then the model's next request
  carries it. A steer after the turn ended fails with "no active turn to steer".
- `turn/interrupt` ends the running turn within a few ms (`turn/completed` status `interrupted`); the same program
  takes the next `turn/start`.
- `thread/tokenUsage/updated` reports every model request (`last`), cached input included in `inputTokens`.

## Decision

1. **Resident by default.** When a turn has Dool2 tools, the Codex brain keeps one `codex app-server` and one thread
   per conversation segment (`ResidentCodex`, `CodexSession`), with the same segment rules as Claude (0054; the shared
   `unseenMessages` moved to `@dool2/brain-cli-util`): only new messages go in as a `turn/start`; a new system prompt
   restarts the program and resumes the thread (`thread/resume`) with the new developer instructions; anything else is
   a new thread that gets the whole transcript. Dool2's system prompt rides as the thread's developer instructions.
2. **The model is per turn.** A side job on the small model passes `model` and `effort` on its `turn/start`; those are
   sticky in Codex, so the next turn sets the thread's own back. No restart.
3. **Steering and stop.** The run handle's `takeSteering` sends `turn/steer` with the running turn's id. A steer the
   program refuses because the turn just ended starts one more turn, which the same run reads to its end (as Claude's
   unechoed line). The stop button sends `turn/interrupt`, and the program is ended if the turn does not end in 5 s.
4. **Events.** Text deltas, the reasoning summary, Dool2 tool calls (serviced over MCP), usage per request
   (`input` without cached tokens, `cacheRead`, `cacheWrite`), `ready` and `first_token` metrics, and the turn's end
   with a reason (`auth`, `quota`, `rate_limit`, `network`, `provider`) from `codexErrorInfo`.
5. **Sub-agents and prewarm.** `subAgent({ kind: 'work' })` starts a program of its own on a copy of the thread
   (`thread/fork`); `explore` starts fresh (0076). `prewarm` starts the program and a thread under the next system
   prompt (0073).
6. **Fallback.** Without Dool2 tools for the turn (side jobs), while the resident program is busy with another
   conversation, or with `DOOL2_CODEX_RESIDENT=0`, a turn runs as one `codex exec --json`, as before.
7. **Policy.** The item types are an allow-list (reply, reasoning, plan, compaction, the person's message, a call to
   Dool2's MCP server). Anything else, a call to another MCP server, or work on another thread ends the turn and the
   program. Approval requests are declined; a token-refresh request is refused: Dool2 never touches the sign-in.

## Why

- The same shape as the resident Claude brain, so the engine, steering, prewarm and sub-agents need no Codex `if`.
- `app-server` is the official program's own documented interface; Dool2 runs it unmodified and identifies itself
  honestly (`clientInfo.name` `dool2`).
- Keeping `exec --json` as the fallback leaves a path that does not depend on the app-server protocol, which Codex
  still marks experimental.

## Consequences

- The app-server protocol is marked experimental by Codex. A new Codex version that renames a method fails the
  replayed fixtures; regenerate the schema (`codex app-server generate-ts`) and rerun the stand-in recordings.
- Threads are saved by Codex like the person's own sessions, so a program that ended can resume them.
- Live behaviour with a real model (steer timing, the error a real sign-out gives) is checked by the person once with
  `scripts/brain-live-check.mjs`; the recordings here use a stand-in.
