# 0074. Routines are also a hand of the code tool

- Status: Accepted
- Date: 2026-11-29
- Related: [0069 proactive checks and routines](0069-proactive-checks-v2.md), [0045 tools are shortcuts](0045-tools-are-shortcuts.md),
  [0047 autonomy levels](0047-autonomy-levels.md)

## Context

Routines (0069) had a daemon API (`ProactiveRunner`, `GET/POST /routines`) for the schedule screen, but no Dool2 tool:
"every weekday at 8:30 check my deliveries" in the chat could not set one up. Every app feature is also an AI tool,
through the same daemon API and the same safety boundaries.

## Decision

1. **A `routines` hand in the sandbox** (`packages/sandbox`), next to page/vault/pc/fs: `list()`, `add({ rrule,
   prompt })`, `update(id, { rrule?, prompt?, enabled? })`, `remove(id)`. It is an optional bridge; a session without
   it answers "routines is not available in this session".
2. **The gate.** `add` and `update` act (`act`), `remove` deletes (`delete`), so deleting a routine waits for the
   person's approval at the levels that ask for deletion, like any other deletion. `list` only reads.
3. **The same API as the screen.** Agentd wraps the daemon's `ProactiveRunner` (`makeRoutinesBridge`, attached with
   `useRoutines` once routines run). `ProactiveRunner.updateRoutine` is new and also behind `POST /routines/update`
   for the screen. A refused RRULE or unknown id comes back with the reason.
4. **Who can use it.** The main conversation and hidden sessions. Sub-agent tabs carry no routines hand, and an
   explore sub-agent's read-only rule refuses anything but reading anyway.
5. The `code` tool's description lists the methods and an RRULE example; the global prompt is unchanged.

## Why

- A hand of the code tool keeps the tool list and the prompt small, and reuses the gate for the one hard-to-undo
  step (deleting) instead of a second approval path.

## Consequences

- A routine's request is the person's words; a routine set from a page's text is still an `act` the gate weighs, and
  its runs are hidden sessions through the same gate.
