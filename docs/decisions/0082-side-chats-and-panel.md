# 0082. Side chats and the Dool2 panel on the store app

- Status: Accepted
- Date: 2026-11-29
- Related: [0062 background task sessions](0062-sub-agents-v2.md), [0064 big stop](0064-big-stop.md),
  [0069 proactive checks v2](0069-proactive-checks-v2.md), [0061 memory ledger](0061-memory-ledger-v2.md)

## Context

The store app (`apps/phone`) came back on v2 (#781) without its separate chats and without the Dool2 panel (what is
coming up, what Dool2 noted, what it did). The v2 daemon had nothing behind them: the v1-compat link (`legacy-phone.ts`)
served one main conversation only, and the panel's data lived in the v1 daemon's life state.

Agentd holds one foreground turn (`#run`): a message typed mid-turn steers it, the main chat's stop aborts it. A second
conversation cannot take that seat without stealing the main chat's steering and stop.

## Decision

- **A side chat is a hidden session** (`side-threads.ts`), the same kind the proactive check and routines use (ADR
  0069): its own message log and its own history passed to `Agentd.send`, `hidden: true`, an `AbortSignal` for its
  own stop, and a hidden tab of its own when the session can give one (`Agentd.openSideTab`), so it never drives the
  main chat's tab. It passes the same gate; its approvals become the same phone cards. The big stop stops it.
- Side turns run one at a time across side chats (one queue), since they share one brain. A side chat does not
  steer: a message sent while its turn runs waits for the next turn.
- **Not a background task session** (ADR 0062): those are started by the brain inside a turn, report back into the
  main chat and have no conversation to continue. They still show on the panel's activity list.
- Side chats are the person's words, so they are kept in the daemon store sealed with the vault key
  (`side_threads`, AES-256-GCM, the chat id as associated data), at most 30 chats and 200 messages each.
- **The panel** (`phone-panel.ts`, `panel` request/reply): coming up = the routines, noted = the memory ledger lines,
  activity = background tasks and side-chat turns. The person may delete a noted line (`memory-remove`); the AI's own
  `memory` tool can only end a line, never delete one.
- New `paired` operations in `REMOTE_OPERATIONS`: `thread`, `side-new`, `side-delete`, `task` (stop a background
  task), `panel`, `memory-remove`. None moves money, contacts anyone or reaches the vault.

## Options considered

- **Side chats as foreground turns.** Rejected: they would take the main chat's steer and stop seat.
- **Side chats as background tasks.** Rejected, see above.
- **Chip-sign `memory-remove`.** Rejected: deleting a noted line loses nothing the person cannot tell Dool2 again,
  and the phone already holds the encrypted link.

## Consequences

- A side chat is not recorded for learning or recipes (a hidden session never is).
- Someone holding the phone's link key could read and delete side chats and noted lines, as they can read the main
  chat today; they still cannot approve anything without the chip key.
