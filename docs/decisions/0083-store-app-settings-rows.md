# 0083. The store app's settings rows on v2: level, payment methods, start over, PC name, report

- Status: Accepted
- Date: 2026-11-29
- Related: [0023 payment methods](0023-my-pay-methods.md), [0030 auto-approve](0030-auto-approve.md),
  [0047 autonomy levels](0047-autonomy-levels.md), [0079 store app chip-signed changes](0079-store-app-chip-signed-changes.md)

## Context

The store app (`apps/phone`, `com.dool2.app`) came back on v2 (#781) without its v1 settings rows: auto-approve, payment
methods, start over, rename the PC and report a problem. The v2 daemon had no handler for them. v1 signed auto-approve
and start over with the phone's software pairing key, which anyone holding the app's link key could also use.

## Decision

Served by the v1-compat link (`legacy-phone.ts`), decided in `phone-settings.ts`:

- **Autonomy level** (`level`, new): lowering is free (it only takes power away). Raising needs a fresh (2 minutes),
  single-use signature by the paired phone's security-chip key (the `pay` key, behind the phone lock, when registered)
  over `levelSignText(level, at)`. Full-auto then goes through `Agentd.setFullAutoVerified()`, which still requires in
  code what ADR 0047 requires: the org allows it, a spending cap is set, a phone is paired. The older app's
  `auto-approve` switch maps to the levels (on = `auto`, off = `ask`; ADR 0030 became level 2) under the same rule.
  The PC app reads the level the daemon runs at, so a change from the phone shows there.
- **Payment methods** (`pay-methods-set`): preferences only (ADR 0023: names, a card company, at most the last 4
  digits; five digits in a row are refused). Replacing the list needs a chip signature over the exact JSON list
  (`payMethodsSignText`). Kept in the daemon store and on the vault; `pay-choice-forget` only removes a remembered
  per-site choice. The AI sees them through `vault.payMethods()`: names and short details, main one first.
- **Start over** (`reset`): chip-signed over `resetSignText`. Runs the big stop, then forgets the phone conversation,
  every memory line and the per-site payment choices; with `services` also the connected marks. The vault, the phone
  pairing, payment methods, routines, the level and the spending cap stay: they are the person's keys and settings.
- **PC name** (`rename-pc`): one plain line (control characters dropped, 40 characters), kept in the store, shown on
  every phone.
- **Report a problem** (`report`): the person's note (500 characters), the app's own trail (300 lines of what was
  pressed and which signals came) and the PC's side (version, level, how many approvals, cards and hand-offs wait) are
  written to one file under `<data>/reports/` (owner-only). No conversation text, typed value or secret. The phone is
  told where the file is, so the person can send it; nothing leaves the PC by itself.
- **My Doori** dressing stays on the phone (local only); the PC does not need it.

## Options considered

- **Keep v1's pairing-key signatures.** Rejected: the pairing key is a software key; ADR 0079 already moved every
  power-raising change from the store app to the chip key.
- **Let the store app sign the v2 full-auto consent envelope.** Rejected for now: the app cannot produce the v2
  Ed25519-over-envelope signature; the chip signature over the exact level is the same proof of presence.
- **Clear the vault on start over.** Rejected: losing every password by one tap is too costly; the vault has its own
  delete.

## Consequences

- Someone holding only the app's link key can lower the level, rename the PC or write a report, nothing more.
- Older apps that send unsigned payment methods are refused with a clear message.
- Threat model rows T50 (raising the level or start over from the store app) and T51 (payment methods).
