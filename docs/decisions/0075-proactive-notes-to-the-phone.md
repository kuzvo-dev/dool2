# 0075. Routine and proactive-check results reach the phone

- Status: Accepted
- Date: 2026-11-29
- Related: [0069 proactive checks and routines](0069-proactive-checks-v2.md), [0063 ask cards](0063-ask-cards-v2.md),
  [0065 forget a lost phone](0065-forget-lost-phone.md)

## Context

A routine or the proactive check that found something told the person only in the desktop window (0069). The person
who set "tell me when the parcel ships" is usually away from the PC. The local HTTP phone client also had no way to
read and answer ask cards, which the relay client already had.

## Decision

1. **Over the relay (v2 app).** `RelayBridge.notify(note)` seals a `NoteMsg` (`{ t: 'note', source, text, at,
   routineId? }`) for each phone that paired with a code in this run and sends it as the `dool2-note` envelope kind,
   which the relay queues like RPC, so an offline phone gets it on return. A device that only tried to pair (a link
   key but no pairing) gets nothing; forgetting the phone (0065) clears the list. `RelayPhoneClient.onNote` hears them.
2. **The installed app (v1).** The same note lands in its conversation as an assistant message (`saved`), the one way
   that app shows Dool2 speaking first. Its own push channel is still out of scope.
3. **Desktop.** The proactive runner's `notify` shows the note in the window as before and calls `relayBridge.notify`.
4. **Ask cards over local HTTP.** `DaemonHttpClient.asks()` / `answer(id, answers | 'dismiss')` over the existing
   `GET /asks` and `POST /answer`, matching the relay client.

## Why

- The note is Dool2's own words, sealed end to end like every other message; the relay sees ciphertext only.
- Sending only to phones that paired keeps a note (which may mention a delivery, an application, a booking) away from a
  device that merely found the room.

## Consequences

- A phone paired in an earlier run receives notes again once it makes its next pairing in this run; persisting the
  paired relay ids is a follow-up.
- The shipped app shows the note when it is open or next syncs; a system notification needs its push channel.
