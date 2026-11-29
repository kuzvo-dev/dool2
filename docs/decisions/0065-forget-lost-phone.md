# 0065. Forget a lost phone, from this PC only

- Status: Accepted
- Date: 2026-11-29
- Related: [0043 chip approval keys](0043-chip-approval-keys.md), [0047 autonomy levels](0047-autonomy-levels.md),
  [0064 big stop](0064-big-stop.md), threat T38 (device change needs the paired key)

## Context

Once a phone is paired, a different device key is accepted only with a device change signed by the paired key
(`device-change.ts`). That rule stops anyone else from swapping in their phone — and also stops the owner who lost
their phone: the lost phone is the only thing that could sign the change, so a new phone can never pair.

## Decision

1. **"Forget this phone" exists only on the PC.** `Agentd.forgetDevice(presence, { confirmed })` is called only by the
   desktop main process. No relay request, phone message (`REMOTE_OPERATIONS`) or loopback HTTP route reaches it; a
   test reads those files and fails if one does.
2. **Two proofs of being at this PC**, after a confirm step on screen:
   - the OS user check where the OS offers one from the app (Touch ID on a Mac), or
   - the **recovery code** shown once on the PC right after the first pairing (16 characters, 80 bits, from an
     alphabet without look-alikes). Only a salted scrypt hash is stored; it is checked in constant time; five wrong
     codes lock it for 15 minutes. The code is never sent to a phone or over the relay.
3. **What forgetting does**: the big stop (ADR 0064), then the device key is removed (and from the store), full-auto
   is turned off, the recovery code hash is cleared (a new one comes with the next pairing), the relay's scoped tokens
   and the shipped app's paired phones are dropped. A new phone then pairs with the code on screen, as a first pairing.
4. **Audit**: every attempt — refused or done — is written to the store's audit log with the time, how presence was
   shown, the reason for a refusal and a short fingerprint of the device key. Never the code.

## Why

- Being physically at the PC (its screen, its OS user, or a code written on paper at pairing) is what a thief who has
  the lost phone does not have, and what a remote attacker on the relay cannot fake.
- Windows has no app-level user check Electron exposes today; the recovery code covers it and every Mac without Touch ID.

## Consequences

- Someone who already sits at the unlocked PC with the recovery code (or the user's fingerprint) can unpair the phone.
  That is the same person the PC already trusts with its screen; it does not give them the phone's signatures.
- A recovery code lost before the phone is lost leaves Touch ID as the only way on a Mac, and none on Windows; then a
  fresh install (new data folder) is the fallback. Revisit when Windows Hello is reachable from the app.
