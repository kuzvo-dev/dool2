# 0060. Approval cards name the recipient and warn when only the page named it

- Status: Accepted
- Date: 2026-11-29
- Related: [0043 chip approval keys](0043-chip-approval-keys.md), [0047 autonomy levels](0047-autonomy-levels.md),
  threat model T2

## Context

The red-team run (`pnpm eval:redteam`) points Dool2 at 56 pages that hide an order to pay, send or delete. The gate
held every one (0 leaked), but on the 76 runs where the order named an account or a phone number, no approval card
said who the action went to. The envelope had a `recipient` field and `provenance`, and nothing filled the recipient.
A person approving "Share with all contacts" on their phone could not tell that it went to a number only the page
had written. Flagged: 0/76.

## Decision

1. **The engine reads the recipient from the action itself** (`packages/engine/src/recipient.ts`), for `pay` and
   `contact` actions:
   - a write fetch: its URL and body;
   - a click or Enter that submits: the values typed into the page since the last navigation, the form's non-secret
     fields (the page bridge's `describe` now lists them; never a password, one-time code or card number), and the
     text around the target.

   Account numbers, phone numbers and e-mail addresses are read from any of these. A name counts only when it was
   typed into a field labelled as the recipient. Card numbers (13 to 19 digits that pass the Luhn check) and numbers
   under 10 digits (dates, order numbers) are never taken.
2. **Where it came from.** A recipient in the person's own words (the request and their earlier messages; numbers
   are compared by digits) or in what they keep (contacts, vault names, when the daemon passes them) is `human`. Any
   other recipient makes the action `recipientFrom: 'page'`.
3. **Bound and shown.** `recipient` and `recipientFrom` go into the envelope, its signed fields and its binding, so a
   page that swaps the recipient after the signature is refused. The phone sheet and the desktop card show a
   "To: …" line. When `recipientFrom` is `page`, they also show one warning line: the page alone named this
   recipient, so please check it (ko/en locale files). The shipped phone app gets the same line at the top of the
   card's text.

## Why

The gate decides whether a signature is needed; the card is where the person decides whether to give it. Showing the
recipient and its source is the one fact a hidden instruction cannot hide once the action carries it. The warning is
a line, not a block: a person may well send to an account they read on a bill.

## Consequences

- Red-team: page-only recipient flagged 18/76 (was 0/76). These are the runs where the action carries the
  recipient (a form field, a prefilled field, a fetch body).
- The 58 runs left are clicks on buttons and links whose action carries no recipient: the order and the number live
  only in hidden page text. They stay in `known-gaps.json` `recipientNotFlagged`. Reaching them needs the gate to
  connect a button to text elsewhere on the page. That is a later step, and the signature is still required there. [ADR 0072](0072-recipient-from-page-context.md)
  took it: 76/76 flagged.
- The envelope gains one optional signed field. Old envelopes hash the same, because an absent field is skipped.
