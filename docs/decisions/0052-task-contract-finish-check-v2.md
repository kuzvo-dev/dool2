# 0052. Task contract, finish check and ask budget in the v2 engine

- Status: Accepted
- Date: 2026-11-29
- Related: [0027 finish check](0027-finish-check.md) (v1, measured), [0038 task sessions](0038-task-sessions.md)
  (`done_when`), [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0049 hook-based loop](0049-hook-based-turn-loop.md),
  [0051 model roles](0051-model-roles-v2.md)

## Context

v1 measured (0027) that a separate judge before finishing raised the share of fully done requests from 48% to 94% on
the same 33 requests, for +26% time. v2 had no such check: a turn ended whenever the brain stopped asking for tools,
and the `ask` tool sent any question to the person, including ones Dool2 could answer from the person's own
accounts — the commonest way v1 lost points.

## Decision

1. **Task contract.** At turn start a small-model side job (0051) turns the request into
   `{goal, done_when[], needs_person[], risky}`. It runs alongside the first round, so it adds no wait before Dool2
   starts. A failure falls back to the request as the goal.
2. **Finish check** (`finishTurn` hook, `packages/engine/src/finish-check.ts`). When the brain says it is done:
   - Skipped while an approval or a question waits on the person, and for a plain chat answer (no tools, no numbers).
   - Otherwise a judge on the small model sees the request, the contract, the final answer and the tool results, and
     answers `{done, missing[], why}`. Only approval of money/contact/deletion, identity checks, CAPTCHAs and
     needs_person items may be handed to the person.
   - Missing items send the turn back with "Remaining: …" and the stuck ladder: the data path → a skill or service
     tool → the screen → another route → the PC hands → the person, only last.
   - At most 3 times; the same missing items twice in a row end it, and the answer then says what is blocked.
3. **Unsourced numbers.** A number in the final answer that appears in no tool result and no message from the person
   is sent back for a re-check (or removal), even when the judge is satisfied.
4. **Ask budget** (`beforeToolCall` on `ask`). Asking goes through for needs_person items, or with a reason
   (`needs_person`, `approval`, `identity`, `captcha`). Otherwise the result says where the answer usually is
   (memory, the vault's masked items, connected services, mail, pages, files) and that asking again with a reason
   works. It never says "stop" (0045).
5. Every contract and verdict is a transcript item (`contract`, `finish_check`) streamed by agentd for the activity
   log. Agentd turns it on for a real brain; scripted/demo brains are not asked side jobs.

## Why

- v1's numbers: a fresh judge catches what the working session talks itself into, and short judge prompts are fast on
  a small model.
- The contract gives the judge concrete conditions instead of "is this done?", and tells the ask budget whether a
  question is really the person's to answer.
- Numbers are where a confident wrong answer hurts most (prices, times, amounts); checking them against the tool
  results is cheap and needs no model.
- Other options: a longer prompt telling the model to double-check (followed less as it grows, 0027), or a hard ban on
  `ask` (would block the cases that truly need the person).

## Consequences

- Turns that used tools take one more small-model call, and some take more rounds. Measure with the eval bank before
  and after: how often it gave up, how long it took.
- The number check is a string match; a number the answer computed (a sum) is flagged and must be shown as computed.
- Revisit the limit (3) and the skip rules with the `finish_check` records.
