# 0079. The store app signs the spending cap and a phone hand-over with its chip key

- Status: Accepted
- Date: 2026-11-29
- Related: [0043 chip approval keys](0043-chip-approval-keys.md), [0047 autonomy levels](0047-autonomy-levels.md),
  [0065 forget a lost phone](0065-forget-lost-phone.md), security fixes #710 and #721

## Context

After #710 the daemon raises the full-auto spending cap only with a phone-signed update, and replaces the paired device
key only with a device-change proof signed by the paired key. Both are Ed25519 signatures by the v2 device key. The
Android app people already have from the store (`apps/phone`, `com.dool2.app`) pairs through the v1-compatible link
(`legacy-phone.ts`). Its registered device key is its software pairing key, and its approvals ride P-256 keys in the
phone's security chip (ADR 0043). It could not sign either change, so a person on the store app could never raise the
cap, and a second phone was simply refused. Vault edits and reveals were already moved to chip signatures (#721).

## Decision

1. **Same rule as the vault operations.** Two new relay operations, both `signed` in `REMOTE_OPERATIONS`: a fresh
   (2 minutes), single-use P-256 signature by the paired phone's chip key (the `pay` key when registered, so the phone
   lock is asked) over a text that binds the exact request. A phone without chip keys is refused.
2. **Spending cap**: `spending-cap { amountKrw, period, at, sig, key }` over `capSignText` (`@dool2/protocol/link`).
   The link verifies it and calls `Agentd.setSpendingCapVerified()`, the way `approveVerified()` follows a verified
   approval. The phone shows the cap and this period's spend from `state.spending`.
3. **A new phone takes over only on the paired phone's word.** When a store-app phone presents a valid pairing secret
   while another phone holds the device key, the link does not pair it. It holds the new phone's public keys and sends
   `device-change-request { id, name, newKeyHash }` to the paired phones that have chip keys. Their answer,
   `device-change { id, decision, at, sig, key }` over `deviceChangeSignText(id, newKeyHash, decision, at)`, binds the
   exact new key. On `approve` the link calls `Agentd.replaceDeviceVerified()` (full-auto is revoked as with any key
   change), unpairs every old phone and finishes the new phone's pairing. On `reject`, expiry (10 minutes) or no
   paired phone with chip keys, nothing changes.
4. The v2 Ed25519 paths (`updateSpendingCap`, `registerDevice` with a proof) are unchanged.

## Consequences

- The store app can raise the cap and move to a new phone without the desktop holding any phone secret.
- A stolen relay link key (software) is not enough for either change: both need the chip, and the `pay` key needs the
  phone lock.
- A lost phone still goes through ADR 0065 (forget on the PC); this decision is for a phone the person still has.
- `setSpendingCapVerified` and `replaceDeviceVerified` trust their caller's check, like `approveVerified`; only the
  phone link calls them.
