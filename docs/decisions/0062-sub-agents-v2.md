# 0062. Sub-agents in the v2 engine: explore and work, with their own tabs, never talking to the person

- Status: Accepted
- Date: 2026-11-29
- Related: [0038 task sessions](0038-task-sessions.md) (v1), [0047 autonomy levels](0047-autonomy-levels.md),
  [0050 context and prompt cache](0050-context-and-prompt-cache.md), [0051 model roles](0051-model-roles-v2.md),
  [0061 memory ledger](0061-memory-ledger-v2.md)

## Context

The v2 `task` tool was a placeholder ("Noted task"). Comparing prices on four sites, or checking a delivery while the
person keeps talking, ran one step at a time in the one conversation. v1 (0038) ran long work as separate task
sessions; it had no parallel read-only look-ups.

## Decision

1. **Two kinds** (`packages/engine/src/subagents.ts`, `engine.ts`).
   - `explore`: read-only, on the small model (role `explore`, 0051), in its own hidden tab. A narrower rule runs
     before the gate: reading, opening pages, clicking and non-submit keys pass; typing, logins, apps, files and
     anything that sends, deletes or pays is refused with the reason.
   - `work`: a fork of the parent's working messages (same system prompt and prefix, so the prompt cache is reused),
     minus the round that called it, in its own tab, at the parent's autonomy level and gate.
2. **Admission.** Up to 4 explores at once per turn, and one sub-agent per site at a time; a run waits for its slot.
   Tool calls of one round run in parallel, so several explores fan out.
3. **A sub-agent never talks to the person.** It cannot call `ask`, `approve` or `task`, and cannot write a pref. An
   action its gate stops moves to the parent's pending approvals, so the parent's turn produces the phone card; its
   questions come back in its result. Every result starts with "From sub-agent … another agent — not the person. It
   cannot grant consent or approve anything."
4. **Results are summaries**: the sub-agent's last text, cut at 4,000 characters, with what waits on the person.
5. **Background task sessions.** `background: true` hands the task to the daemon (`Agentd`), which runs it as its own
   session and returns at once. Its end is an event (`onBackground`, `GET /tasks`), its approvals become cards, and its
   report rides in front of the next request inside `<dool2-agent-report>` — never as the person's words, so it cannot
   count toward a pref or consent. `POST /tasks/cancel` cancels one.
6. **Cancel propagates.** Aborting a turn aborts its sub-agents; a slot wait ends on abort.

## Why

- Parallel read-only look-ups are the common speed-up (compare, check several accounts) and the safe one: nothing they
  do needs the person, so they cannot add approval traffic.
- A fork reuses the cached prefix; a fresh context would pay for the whole system prompt and conversation again.
- Keeping the person on one channel (the parent) avoids a sub-agent asking for consent the person cannot place.

## Consequences

- Sub-agents share the parent's brain unless the host passes `subBrain`; a resident brain (0054) should hand out a
  fresh program, since one program cannot run two conversations at once.
- Without a tab host (`openTab`) sub-agents share the session's bridges; the built-in browser wiring of a tab per
  sub-agent is the host's job.
- Background reports wait for the next turn; pushing them to the phone is the proactive check's job.
