# 0063. Cards that ask the person: scope, confirm with a draft, and questions, answered in the same turn

- Status: Accepted
- Date: 2026-11-29
- Related: [0047 autonomy levels](0047-autonomy-levels.md), [0052 ask budget](0052-task-contract-finish-check-v2.md),
  [0061 memory ledger](0061-memory-ledger-v2.md), [0062 sub-agents](0062-sub-agents-v2.md)

## Context

The v2 `ask` and `approve` tools only echoed their arguments ("Asked the user: …"). The turn then ended and the person
answered in a new message, so the work lost its place, several questions came one turn at a time, and there was no
way to show what was about to be sent before sending it.

## Decision

1. **One card shape, three kinds** (`packages/core/src/ask.ts`), several batched on one card (`questions`, up to 6):
   - `scope`: permission to reach somewhere, with what it covers — allow or not;
   - `confirm`: an action shown as a draft first (message, email, payment: to, subject, body, amount, rows; masked
     values only) — go ahead or not, with an optional correction;
   - `question`: options, and free text when allowed.
   `approve { label, draft }` is one confirm item.
2. **The answer resumes the same turn.** The engine's `asker` seam holds the tool call until the person answers;
   the result reads "The person answered: …" item by item. Answers that do not fit (a choice outside the options) are
   dropped; a card with no usable answer stays open. No answer within 15 minutes (or a dismiss, or the turn stopping)
   closes the card and the result says so — the work can go on with what does not depend on it.
3. **Answers are the person's words.** They count toward the pref provenance check (0061). A sub-agent cannot ask
   (0062).
4. **A go-ahead is not a signature.** Confirming a draft agrees to its content; money, contact and deletion still pass
   the gate when they run, with the phone signature where the level needs one (0047). The result says this.
5. **Where cards show.** The daemon keeps the open cards (`Agentd.asks()/answer()/dismissAsk()`), streams `ask` and
   `answer` events, and serves `GET /asks` and `POST /answer`. The desktop draws the card in the chat; the phone gets it
   over the relay (`asks` with the `pending` capability, `answer` with `approve`) and shows it as a bottom sheet. The
   first answer from either closes it on both. Copy in ko and en.
6. The ask budget (0052) treats a card made only of scope/confirm items as reason `approval`.

## Why

- Holding the call keeps the turn's context and the prompt cache; a new message would rebuild both.
- Batching is what people do anyway ("which date, and may I read your card statement?"), and one card is one
  interruption.
- Keeping the draft confirmation separate from the signature keeps the security boundary in one place (the gate),
  whatever the AI shows on a card.

## Consequences

- A turn can wait up to the card's timeout; the daemon accepts steering and an abort meanwhile.
- The loopback phone client (HTTP) has no `asks` yet; the relay client does.

## Amendment (2026-11-29): the installed store app

The Android app from the store talks to the daemon through the v1-compatible link (`legacy-phone.ts`), not the
`pair-rpc` relay protocol. The link pushes the open cards as `ask-cards` (and in `state.asks`) whenever one opens or
closes (`Agentd.onAsksChanged`), and takes `card-answer { id, answers | dismiss }` as a `paired` operation: an answer
is the person's words, not a signature, so the gate still decides money, contact and deletion. The work line says
"waiting for your answer" while a card is open.
