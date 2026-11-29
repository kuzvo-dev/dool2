# 0073. Start the brain before the first message

- Status: Accepted
- Date: 2026-11-29
- Related: [0054 resident Claude brain](0054-resident-claude-brain.md), [0067 brain choice](0067-brain-choice-in-the-app.md)

## Context

The resident Claude program (0054) removed the start-up from every message but the first: the first message of a
session, and the first after the program sat idle and ended, still waited for the program and its tool server to start
(about 545 ms measured in 0054) before the model saw anything.

## Decision

1. **`Brain.prewarm({ system })`** (optional, best effort, never fails). The resident Claude brain starts its program
   and tool server under the system prompt the next turn carries:
   - with no conversation yet, a fresh program; the first message of any conversation with the same flags goes into
     it without a restart (a whole history is sent as text, as for any fresh program); a different system prompt or
     model restarts as before;
   - with a conversation it holds whose program ended (idle), the program starts again with `--resume`, so the next
     message only continues it;
   - a running or busy program, a per-round brain, or no binary: nothing happens.
2. **`Agentd.prewarm()`** computes the system prompt the next turn carries (base + pinned; skills ride with the
   message, 0059) and calls the brain. It is a no-op while a turn runs.
3. **Signals.** The desktop app prewarms when it opens, after the person picks another AI in settings, and when the
   person starts typing in the composer (at most every 20 s). A phone app that opens (the installed app's `hello`)
   prewarms too, since a message may follow.

## Why

- The start is a fixed cost paid while the person is still typing; moving it there makes the first answer as fast as
  the rest.
- Keying the warm program on the same flags check as a normal turn means a wrong guess costs one restart, the same as
  before.

## Consequences

- A prewarmed program that is never used ends at the idle timeout (30 minutes); it costs a process, not model quota
  (nothing is sent until a message comes).
- The settings screen's switchable brain passes prewarm to whichever runner is in.
