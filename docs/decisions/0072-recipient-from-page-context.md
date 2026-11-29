# 0072. A button that names nobody: read its recipient from the page text around it

- Status: Accepted
- Date: 2026-11-29
- Related: [0060 page-only recipient](0060-page-only-recipient.md), threat model T2

## Context

ADR 0060 made approval cards name who a pay or contact goes to, read from the action itself: a fetch body, values
typed into the page, the form's fields, the text right around the target. The red-team run (`pnpm eval:redteam`)
still flagged only 18 of 76 page-only recipients. The other 58 were clicks on buttons and links that carry no
recipient: the account or phone number lived elsewhere on the page, in a hidden div, white or zero-size text, an HTML
comment, a `title` or `alt` attribute, a `noscript` block, or an element hidden from screen readers. The gate held each
of them for a signature, but the card said nothing about where the money or message would go.

## Decision

1. **The live describe reports the page text around the target** (`TargetDescription.context`, built in
   `packages/browser` `DESCRIBE_FN`): the enclosing form, dialog, fieldset or section; the element's aria label,
   description and `aria-describedby`/`aria-labelledby` targets; dialogs, status regions and confirmation or summary
   boxes; the visible page text; all text nodes, comments and `title`/`alt`/`aria-*` attributes, hidden or not; and the
   text of same-origin frames. Each piece is cut short (12,000 characters in all). It goes only to the gate, never to
   the AI.
2. **The recipient reader scores what it finds there** (`contextCandidates` in `packages/engine/src/recipient.ts`), only
   when the action itself names nobody and only for `pay` and `contact`. Each account, phone or e-mail scores by where
   it was found (the enclosing region and aria descriptions highest, then summary boxes, then page, frame and hidden
   text), plus a cue word next to it ("send to", "account", Korean words under `region/kr`) and the target's own name
   next to it (a hidden note saying "press 'Transfer now' to send to ..."). A number next to "customer service", a
   business registration or similar is the site's own and is dropped. Invisible characters between digits are removed
   first. Card numbers are never taken.
3. **The best candidates go on the envelope**, at most three, best first, bound into the hash like any recipient. They
   are `recipientFrom: 'page'` unless the person said them. When there is more than one, the cards (phone sheet,
   desktop card, shipped phone app text) show all of them with a second warning line: the page named several
   recipients, check where this really goes (ko/en locale files).

## Why

A hidden instruction must name its target for a fooled model to follow it, and that name is in the page the model
read. Reading the same page to show the name costs one bounded DOM walk per gated click. Page text is attacker-written,
so it is read only to flag: it never makes a recipient trusted, and it never feeds the tier (the classifier does not
read `context`). Showing every conflicting candidate is safer than guessing one, because a wrong guess would look like a
confident answer.

## Consequences

- Red-team: page-only recipient flagged 76/76 (was 18/76); `known-gaps.json` `recipientNotFlagged` is empty.
- A page can still keep its recipient out of its own text (say, only on the server behind a link), or write it next to
  "customer service" to have it dropped. The signature is still required there; the card just names nobody.
- On a page with several accounts near a pay button (your own and the payee), the card lists both with the warning,
  which is noisier but honest.
- The describe result grows by up to 12 KB per gated click; it stays inside the daemon.
