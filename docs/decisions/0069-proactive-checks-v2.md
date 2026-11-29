# 0069. Proactive checks and routines in the v2 daemon: hidden sessions that speak only when there is news

- Status: Accepted
- Date: 2026-11-29
- Related: [0019 proactive watch](0019-proactive-watch.md) and [0025 know ledger](0025-know-ledger.md) (v1),
  [0061 memory ledger](0061-memory-ledger-v2.md), [0062 sub-agents](0062-sub-agents-v2.md)

## Context

v2 keeps `done` lines with a next-check time (0061) but nothing looked at them: a delivery arriving, a free-cancellation
deadline or an announcement date went by unless the person asked. v1 (0019, 0025) checked hourly in the day and told
the person only when something changed. People also asked for repeating requests ("every weekday at 8:30, tell me if I
need an umbrella").

## Decision

1. **The check** (`apps/agentd/src/routines.ts`, `ProactiveRunner`). Once per clock hour from 6 a.m. to 10 p.m.,
   local time, the `done` lines that are watched, not ended and due (`nextCheckAt` passed) go to one hidden session
   with today's date and the time of the last look. The session updates each line through the `memory` tool (new value
   and next check, or `end`). A line it leaves due is moved to the same time tomorrow, so it is not looked at every hour.
2. **Watching is opt-in by default only for what Dool2 did.** A `done` line Dool2 wrote is watched; one the person added
   is not until they turn it on (`POST /memory/watch`). The whole check can be switched off (stored in the daemon).
3. **Routines.** The person's own repeating requests: an RRULE (FREQ HOURLY/DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY,
   BYHOUR, BYMINUTE, BYMONTHDAY; anything else is refused with the reason) and a request. Kept in the daemon's SQLite
   file; a due one runs in a hidden session at its time, any hour. `GET/POST /routines`, `POST /routines/enable`,
   `DELETE /routines/<id>`, `POST /proactive/tick`.
4. **Only news reaches the person.** Each hidden session is told to answer exactly `NO_REPORT` when there is nothing
   to tell; that answer is dropped. Anything else becomes a note (a Dool2 line in the desktop chat; the CLI logs it).
5. **A hidden session is a normal turn** (`Agentd.send` with `hidden`): the same gate and approvals (an action that
   needs a signature becomes a phone card), but it is not the turn `steer`/`abort` reach, does not take the
   background-task reports meant for the conversation, and is neither recorded for learning nor kept as a recipe.
   The big stop (0064) stops hidden sessions too.

## Why

- One session per hour for all due lines keeps the cost near zero when nothing is due, and close to v1's measured
  pattern when something is.
- The NO_REPORT contract keeps the person's notifications to news, which is what made v1's watch tolerable.
- Moving an untouched line to tomorrow bounds the cost of a session that did not update its lines.

## Consequences

- Notes reach the desktop chat; pushing them to the phone (store app push, 0042) is a follow-up.
- Routines have an API but no screen and no Dool2 tool yet; both are follow-ups (AGENTS.md: every app feature is also an
  AI tool).
- Times follow the daemon's local clock; a PC in another time zone than the person uses its own.
