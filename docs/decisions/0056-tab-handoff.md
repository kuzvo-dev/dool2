# 0056. Hand one tab to the person for a CAPTCHA or an identity check

- Status: Accepted
- Date: 2026-11-29
- Related: [0012 phone link](0012-phone-link.md), [0046 built-in browser](0046-built-in-browser.md),
  [0047 autonomy levels](0047-autonomy-levels.md), [0052 task contract, finish check and ask budget](0052-task-contract-finish-check-v2.md)

## Context

Dool2's browser is invisible: its own hidden Chromium (ADR 0046). A CAPTCHA or an identity check is a step only the
person may do, and Dool2 never solves or skips it (threat T8, T37). In v1 the person did it in their own Chrome; in v2
there is no window to bring forward. The engine's ask budget already lets `ask` through with reason `captcha` or
`identity` (ADR 0052), but nothing put the tab in front of the person or kept Dool2 off it meanwhile. The shipped phone
app already has a remote screen (`screen` frames, `remote` input, a hand-off card with an open button) that v2 did not
serve.

## Decision

1. **A tab has an owner**: `dool2`, `handedToPerson` (Dool2 asked; nobody opened it yet) or `person` (the person
   opened the view or acted). `HandoffController` in `apps/agentd/src/handoff.ts` holds it.
2. **The engine hands over by itself.** An `ask` with reason `captcha` or `identity` hands the tab `page.*` works in to
   the person and waits; the `ask` call returns only when the person presses Done (or the turn stops). Then the brain
   reads "the tab is Dool2's again, take a fresh snapshot" and the turn goes on. No new tool, no prompt rule.
3. **While a tab is not Dool2's, Dool2's acting calls on it fail** with a clear result ("the person is using this tab
   now"): page goto/click/type/press/fill, write fetches and vault fills. Reads still work. This is done by wrapping the
   host bridges inside Agentd, so every brain and every sub-task goes through it.
4. **The view is the tab's screencast**: Chromium's `Page.startScreencast` JPEG frames, at most 5 per second to each
   viewer. The shipped app pulls frame by frame (`screen`); newer viewers get frames pushed. A frame is only produced for
   a tab handed over now.
5. **The person's input is real input on that tab only**: tap (ratio of the picture), text, a named key or a scroll,
   checked and sent as CDP `Input.*` events through the browser caller's `remote` command. Nothing else (no script, no
   navigation by URL, no other tab).
6. **Who can reach it**: the desktop window ("show on this PC": the pane shows the tab live, clicks, typing and
   scrolls go into it, with the same Done) and the phone links. Over the relay, `screen` and `remote` are added to the
   fixed `REMOTE_OPERATIONS` list and accepted only from a paired device. On the v2 relay path the scoped phone token
   gains a `handoff` capability (list, watch, input, done); frames are pushed in `screen` envelopes, which the relay
   never queues, and are dropped when one would exceed the relay's message cap.
7. **Frames are never logged or kept.** They are passed to viewers and dropped.

## Why

- Handing over inside `ask` keeps the turn alive: no second turn, no lost context, and the finish check already treats
  an answered `ask` as waiting on the person.
- Guarding at the bridges (not in the prompt) means a brain that ignores the hand-off, or a parallel tool call, still
  cannot press on the person's tab.
- The screencast is already used by the desktop mirror and costs nothing while nobody watches.
- Other options: show the hidden window (breaks "nothing pops up", and does not work from the phone); let the AI read
  the CAPTCHA (forbidden, T8).

## Consequences

- A CAPTCHA no longer dead-ends a task: the person solves it on the phone or the PC and Dool2 continues.
- While a tab is handed over, the turn waits. Stopping the turn cancels the hand-off.
- Only one tab per hand-off; the page bridge follows one tab (and its popups), so that is the tab in question.
- Revisit when tasks run several tabs at once: each task's page bridge then needs its own current tab.
