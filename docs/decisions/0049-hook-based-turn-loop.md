# 0049. The turn loop has hooks, runs tools in parallel, and takes messages mid-turn

- Status: Accepted
- Date: 2026-11-29
- Related: [0027 finish check](0027-finish-check.md), [0035 resident session](0035-resident-agent-session.md),
  [0038 task sessions](0038-task-sessions.md) (steering through the next tool result),
  [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0047 autonomy levels](0047-autonomy-levels.md)

## Context

The v2 engine (`packages/engine/src/engine.ts`) ran a turn as one loop: a brain round, then each tool call awaited
one after another, then the next round. Everything that v1 measured as worth having — the finish check (0027),
compaction and cache-aware prompts (0036), per-role models (0037), steering a running task (0038) — had nowhere to
plug in except as more branches inside that loop. `RunHandle.steer` only pushed to an array the loop never read
again, and the daemon had no handle on a running turn: a message sent from the phone while Dool2 worked waited in a
queue until the whole turn ended, and the phone's stop button only hid the output while the turn kept running.

## Decision

1. **A loop with hooks** (`packages/engine/src/hooks.ts`). The loop runs rounds and tool calls; the rest plugs in:
   - `beforeToolCall` / `afterToolCall`: every call, including the ones a CLI brain services itself through
     `handle.tools`, so a hook sees the same calls whichever brain runs. Before can rewrite a call or answer it
     without running it; after can rewrite the result.
   - `finishTurn`: when the brain ends a round without tools; it may return `continueWith` to send the turn back to
     work (the finish check plugs in here).
   - `prepareNextTurn`: the model and effort of the next round (`TurnInput.model`, `TurnInput.effort`).
   - `transformContext`: reshapes the working messages before a round (compaction); the result replaces them.
   - `getSteeringMessages` / `getFollowUpMessages`: messages from the person to inject now / after the work.
   - `prepareRequest`: a last look at the exact request (cache markers).
   `composeHooks` chains several sets; the engine's own steering set comes first.
2. **Tools in parallel.** Calls the brain leaves to the loop run at once; `code` (shares the page and the sandbox
   scope) and `approve` (approval state) stay in their order on one lane. Results go back in call order. The gate is
   unchanged: every acting bridge call still passes it inside the sandbox.
3. **A run handle** (`RunController`: `steer`, `followUp`, `abort`). The daemon (`Agentd`) keeps it while a turn
   runs:
   - A message sent meanwhile is injected before the next round. For a brain that runs its own tool loop (the
     subscription CLIs), it rides on the next tool result, as in 0038; if none comes, it gets its own round when the
     brain finishes. Only when no turn can take it does it wait in the queue.
   - `abort` ends the turn at once, even while the brain call is pending, and the phone's stop button now calls it.
4. **Live events.** Transcript items stream through `onEvent` as they happen instead of being replayed at turn end.
5. A round's text is one assistant message, not one per streamed delta.

## Why

- One hook per concern keeps each mechanism small and testable with the scripted brain, and lets later work (context
  management, model roles, the finish check) land as separate modules instead of a growing loop.
- Parallel calls cut the wait when a round asks for several lookups; keeping `code` ordered avoids two snippets
  racing on one page.
- Steering mid-turn is what the person expects from a helper: "actually, Saturday" should change the work now, not
  after it finished the wrong thing.
- Other options: an event emitter around the old loop (still needs the loop to consult it at the same points), or a
  plugin per brain (the hooks would then differ between CLI and API brains).

## Consequences

- The order of a tool result in the transcript moves after the round's `turn_end` (the round's calls run once the
  round ended). Tests were updated.
- A message the phone sends while Dool2 works is answered in the same turn, so the phone shows one answer for both.
- Revisit the sequential set if another tool turns out to share state, or when page work can run on separate tabs.
