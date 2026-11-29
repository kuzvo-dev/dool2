# 0081. The store app's Feed, Ideas, Goals and Library tabs on v2

- Status: Accepted
- Date: 2026-11-29
- Related: [0061 memory ledger](0061-memory-ledger-v2.md), [0069 proactive checks](0069-proactive-checks-v2.md),
  [0074 routines hand](0074-routines-hand.md), [0075 proactive notes to the phone](0075-proactive-notes-to-the-phone.md),
  [0079 store app chip-signed changes](0079-store-app-chip-signed-changes.md)

## Context

The store app (`apps/phone`) was cut down to the chat for 0.3.0 (#781) because the v2 daemon did not serve the v1
`life` messages behind its Feed, Ideas, Goals and Library tabs. v2 keeps the same kinds of things in other places:
routine and proactive results, the memory ledger, routines, and the files its browser saves.

## Decision

`apps/agentd/src/phone-life.ts` builds the v1 `LifeState` from v2 data and applies the app's `life-action`s there. The
link serves `life`, `life-page`, `life-item`, `life-action` and `file-chunk` as `paired` operations.

| Tab | v1 | v2 backing |
| --- | --- | --- |
| Feed | the daemon's feed | routine and proactive-check results (now also kept in the daemon store), background tasks that finished this session, and the ledger's `done` lines Dool2 wrote; reactions and answers are kept with it |
| Ideas | catalog + suggestions | the app's own catalog (protocol/ideas.ts) plus up to 4 suggestions a hidden session writes from the ledger when the person presses [Find ideas] |
| Goals | goals with categories and plans, and scheduled jobs | the person's routines (the same ones the `routines` hand and the PC change). v2 routines have no category or plan steps, so all show as scheduled jobs and `goal-step` is refused. A new one needs a time v2 routines can express (daily, weekly, monthly at a time, or every N hours) |
| Library | made things and files | notes the person saved from the phone, and the files directly in `<data>/downloads` and `<data>/prints` |

- Files go to the paired phone in `FILE_CHUNK` pieces, at most `FILE_MAX`. Only regular files directly in those two
  folders are listed or sent: no links, sub-folders, hidden files or a path that resolves outside them.
- A library delete moves a file into `.trash` in its folder and removes a saved note. Nothing the person cannot get
  back on the PC is deleted from the phone, so these stay `paired` (no chip signature). Memory lines can be deleted from
  the phone as on the PC memory screen.
- Every one of these is already something Dool2 can do in conversation: routines through the `routines` hand, the
  ledger through `memory`, and the files are ones Dool2 itself saved.

## Consequences

- The tabs show real data again; a routine set on the PC or by Dool2 shows on the phone and the other way round.
- Not carried over: goal categories and plan steps, recipes on the phone (kept on the PC memory screen), one-time and
  minute-interval schedules, library thumbnails.
- [Find ideas] and [Run now] start a hidden session, which uses the person's AI quota like any turn.
