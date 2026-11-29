# 0072. A brain session of its own for each sub-agent

- Status: Accepted
- Date: 2026-11-29
- Related: [0062 sub-agents](0062-sub-agents-v2.md), [0054 resident Claude brain](0054-resident-claude-brain.md),
  [0050 context and prompt cache](0050-context-and-prompt-cache.md), [0051 model roles](0051-model-roles-v2.md)

## Context

ADR 0062 left `subBrain` to the host, and no host set it, so sub-agents ran on the parent's brain. The resident Claude
brain keeps one program per conversation; while the parent waits on a `task` call that program is busy, so each
sub-agent fell back to a per-round program, and a `work` fork paid for the parent's whole conversation again.

## Decision

1. **`Brain.subAgent({ kind })`** (`packages/brains`): an optional method that hands out a brain of its own for one
   sub-agent. The engine uses the host's `brainFor` first, then `brain.subAgent`, then the parent's brain, and closes a
   brain it did not share when the sub-agent ends (done, error or cancelled). Agentd's background tasks do the same,
   and the settings screen's switchable brain passes the call to whichever runner is in.
2. **Resident Claude.** `subAgent` builds a new Claude brain with the same options: its own program and its own tool
   server (socket and token file), ended on `close()`.
   - `explore` starts a fresh session; the engine's per-request model (role `explore`, 0051) puts it on the small
     model.
   - `work` takes the parent program's fork point (its CLI session id and the user messages it took) and starts with
     `--resume <parent> --fork-session`: a new CLI session that continues a copy of the parent's conversation, so only
     the brief goes in and the cached prefix is reused. Without a parent session yet it starts fresh.
3. **CLI per-round brains and the API-key brain** already start a program or a request per turn; `subAgent` hands out
   a separate instance so the lifecycle is the same everywhere.

`--fork-session` was checked once on Claude Code 2.1.325 with a tiny haiku turn: the fork answered from the parent's
conversation under a new session id and read the cache (`packages/brain-claude/fixtures/fork-session.jsonl`).

## Why

- One program cannot run two conversations; a program per sub-agent removes the busy fallback.
- Forking the CLI session reuses the parent's cache instead of sending the transcript again.
- A tool server per sub-agent means a sub-agent's tool calls reach its own handler (its own tab and gate), never the
  parent's.

## Consequences

- Every sub-agent pays one program start (about half a second); parallel explores start in parallel.
- A work fork carries the parent's conversation, as a work sub-agent already did (0062); it still cannot talk to the
  person or grant consent.
