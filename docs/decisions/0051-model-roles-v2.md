# 0051. Model roles in the v2 engine: side jobs on the small model of the same brain

- Status: Accepted
- Date: 2026-11-29
- Related: [0037 model profiles](0037-model-profiles.md) (v1), [0050 context and prompt cache](0050-context-and-prompt-cache.md),
  [0049 hook-based turn loop](0049-hook-based-turn-loop.md)

## Context

v1 measured (0037) that side jobs — the before-finishing judge, quick checks, the auto-approve review — took 10 to 20
seconds on the chosen model while answering one line of JSON, and moved them to a small model. v2 had one model for
everything and no way to pick a model per call: the CLI brains read `--model` from their options only, and the API
brain from its constructor. v2 also adds new side jobs (the compaction summary of 0050, the task contract and judge
of 0052).

## Decision

1. **The profile table** (`packages/engine/src/models.ts`) gains `smallModel`: `haiku` for Claude Code, the fast
   catalog model for Codex (as v1 pinned), and per chosen model for the API brain (`pi:claude-sonnet-5-5` →
   `claude-haiku-5-5`, `pi:gpt-5.6` → `gpt-5.4-mini`). Entries only where a difference is known.
2. **Roles** (`modelForRole`): `chat` and `work` run on the model the person chose; `judge`, `summarize` and
   `review` run on the small model, or on the chosen one when there is none.
3. **A per-request model** (`TurnInput.model`, `TurnInput.effort`): the CLI brains pass it as their own `--model`
   (the same official program, unmodified, with its documented flag); the API brain sends it as the request's model.
   The engine's `prepareNextTurn` hook can set it per round.
4. **Side jobs** (`createSideJobs(brain)`): one short call with its own instructions, no tools (the CLI attaches no
   tool server), low effort, never in the visible conversation. If the small model fails (missing from the install
   or the account), it is retried once on the chosen model.
5. Unlike v1, the summary moves to the small model: v2 summarizes the transcript text it holds, not a resumed CLI
   session, so there is no warm cache on the chosen model to lose.

## Why

- Short judging prompts answer in seconds on a small model, and the person waits for the judge (0052).
- Using the same brain keeps one sign-in and one key; no second provider to set up.
- The fallback keeps a newer catalog or a plan without the small model from breaking every side job.

## Consequences

- Side-job quality on the small model must be watched; the finish check logs each verdict.
- Effort is passed but only brains that can set it use it.
- Revisit an entry when a brain changes its catalog, or when evals show a role needs the chosen model.
