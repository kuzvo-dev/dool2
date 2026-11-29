# 0064. One big stop on every screen

- Status: Accepted
- Date: 2026-11-29
- Related: [0049 hook-based turn loop](0049-hook-based-turn-loop.md) (the run handle), [0056 tab hand-off](0056-tab-handoff.md),
  [0047 autonomy levels](0047-autonomy-levels.md)

## Context

A person who sees Dool2 doing the wrong thing needs one button that stops it now, wherever they are. v2 had pieces:
`RunController.abort()` for the turn, a phone `cancel` that aborted the turn and closed that turn's sheets, and a Stop
button on the desktop pane that did nothing. Approval cards stayed waiting (and an already-signed one could still
resume), handed-over tabs stayed handed over, and nothing said what had been stopped.

## Decision

1. **`Agentd.stopAll()`** stops everything at once and returns a `StopSummary` (`turn`, `approvals`, `handoffs`,
   `requests`, `tasks`):
   - aborts the running turn; its sub-agents abort with it (cancel propagates through the run handle);
   - drops every approval card waiting for a signature and forgets signed-but-not-run approvals, so nothing resumes
     later;
   - cancels every tab hand-off (the tab goes back to Dool2, the waiting `ask` returns "cancelled");
   - runs every registered **stopper** (`addStopper`): the phone link closes all its sign-in / info sheets and drops
     queued messages; background tasks register theirs the same way;
   - tells every listener (`onStopped`) what was stopped.
2. **Every screen calls the same thing**: the desktop pane's Stop button, a tray menu item, a global shortcut
   (`Ctrl/Cmd+Shift+Escape`), the shipped phone app's stop (`cancel` / `conversation-cancel`), the v2 phone app's
   "Stop everything" (a new `stop` relay request) and `POST /stop` on the loopback API.
3. **Each screen says what was stopped** in one line ("멈췄어요: 하던 일, 승인 요청 1개 …"), whichever screen pressed it.
4. **Anyone paired may stop.** Stopping only takes power away, so the scoped phone token gets a `stop` capability
   (still never `admin`).

## Why

- One function with stoppers keeps the list of "things that run" in one place; a new kind of work (background tasks)
  registers itself instead of every screen learning about it.
- Dropping signed-but-unrun approvals matters: "stop" must not mean "stop until the next turn resumes the payment".
- A global shortcut and the tray reach the stop when the window is closed or behind other windows.

## Consequences

- After a stop, a payment or send needs a fresh card and a fresh signature.
- A paired phone can stop the PC's work at any time; that is the point. A stolen paired phone could keep stopping work
  (an annoyance, not a loss); forgetting the phone (lost-phone recovery) removes it.
- The shortcut may be taken by another app; the daemon logs that and the other stops still work.
