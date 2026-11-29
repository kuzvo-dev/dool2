# 0080. Store app notifications on v2 are generic wake-ups

- Status: Accepted
- Date: 2026-11-29
- Related: [0042 store app push](0042-store-app-push.md), [0075 proactive notes to the phone](0075-proactive-notes-to-the-phone.md),
  [0079 store app chip-signed changes](0079-store-app-chip-signed-changes.md)

## Context

The store app (`apps/phone`, `com.dool2.app`) came back on v2 without notifications: the v2 daemon had no handler for
the app's `app-push` registration, so approvals, cards that ask the person, sign-in sheets, hand-offs and new-phone
requests reached the phone only while the app was open. An app whose main job is to be asked must be able to wake the
person. The official relay already serves `POST /push` (ADR 0042, `apps/relay/src/push.ts`).

ADR 0042 sealed the real text ("Approval waiting: apple payment · 9,900 won") with the phone's own key. That text then
sits on the lock screen, where anyone holding the phone can read it, and the sealed size still tells the relay roughly
what happened.

## Decision

- The v1-compat link (`legacy-phone.ts`) accepts `app-push` as a `paired` operation: an FCM token and a 32-byte key the
  phone made, checked by shape, kept with the paired phone in the daemon store, and dropped on `null` or when the relay
  answers 410 (FCM no longer knows the token).
- **A notification is only a wake-up.** Each kind has one fixed line in the daemon's phone copy (`approval`, `ask`,
  `login`, `info`, `handoff`, `device`, `note`, `done`) and where to open (`#a=<approval id>` or the chat). No label,
  amount, site, recipient or answer text is ever put in it. The app fetches the real content over the encrypted link
  once it opens.
- That fixed line is still sealed with the phone's key (AES-256-GCM, `app-push.ts`) and goes through the official relay
  as an FCM data message, so neither the relay nor FCM can tell which kind it was.
- Each thing wakes the phone once (an approval announced twice buzzes once). The new-phone request only wakes the
  phones that can decide it.

## Options considered

- **Seal the real text (ADR 0042 as is).** Rejected for v2: the lock screen shows it to anyone holding the phone.
- **Plain fixed text in the FCM notification part.** Rejected: FCM and the relay would learn the kind, and FCM would
  show it even when the app cannot open it.

## Consequences

- The person cannot tell from the lock screen what to approve; one tap opens the app at the right card.
- The relay learns that a token got a wake-up at a given time, nothing else. Rate limits stay on the relay (30 a minute
  per token).
- Needs the same one-time setup as ADR 0042: the Firebase project for `com.dool2.app` (its `google-services.json` in the
  Android build) and the `FCM_SERVICE_ACCOUNT` secret on the official relay.
