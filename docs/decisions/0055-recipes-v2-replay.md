# 0055. Recipes v2: keep the code that got a request done, and run it whole on the next one

- Status: Accepted
- Date: 2026-11-29
- Related: [0034 remembered routes](0034-remembered-routes.md), [0044 recipes](0044-recipes.md),
  [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0046 built-in browser](0046-built-in-browser.md),
  [0047 autonomy levels](0047-autonomy-levels.md), [0048 skill shape](0048-skill-shape.md),
  [0052 finish check](0052-task-contract-finish-check-v2.md)

## Context

v1 measured where a web task's time goes (ADR 0034, 0044): 73% of a turn was the AI choosing the next step, a click
step took about 3.5 s (1.8 s the click, 1.7 s the AI picking the next one), and 448 of 1,807 turns with three tool
calls or more repeated an earlier turn's tool sequence. v1 recipes (ADR 0044) only offered the earlier steps as a hint;
the AI still walked them one round trip at a time.

v2 changes what a step is. The AI works through the `code` hand (QuickJS, ADR 0045): a step is a JavaScript snippet
over the gated `page`/`vault`/`pc`/`fs` bridges. Skills can carry functions (`functions/*.js`, ADR 0048) that run in
the same sandbox as `skills.<id>.<fn>(args)`. And the built-in browser binds each snapshot ref to its element and
says what every action caused (#738, #746). So the snippets that got a request done are already a program; what was
missing is keeping them, making them fit the next request, and knowing when they no longer fit.

## Decision

1. **Capture after a passed turn.** The tool runtime keeps a trace of every `code` call: its source, whether it worked
   (no error, no approval left waiting), when it ran, how many acting calls the gate let run, and for each ref it acted
   on, the node that ref named at the time (role, visible name, page address) — never a typed value. When the turn's
   last finish check passed (ADR 0052) and nothing waits for the person, the daemon captures a recipe
   (`@dool2/skill-learn` `captureRecipe`, `apps/agentd/src/recipes.ts`):
   - the successful runs in order; a run in the middle that only read the page and kept nothing (no acting call, no
     assignment that outlives it) is dropped as a look-around;
   - each acted-on ref literal becomes `await __rx.ref('e12', { role, name, url })`;
   - string literals that hold the person's words (quoted phrases, 1-3 word runs, a Hangul word without its trailing
     particle, as written or URL-encoded, whole words only, never a UI label the run pressed) become parameters,
     named after the query key they sit under (`?q=` → `args.q`) or `text`, `text2`;
   - a turn that used the vault is not captured (a login is the vault's job on the next run), nor one with no page
     work.
2. **Shape: a user-local skill.** Each recipe is a skill folder in the data folder (`recipes/<id>/`): `SKILL.md`
   (status `draft`, matched by the site's URL globs and the request's words without the parameters),
   `functions/replay.js` (`@draft @recipe`), `recipe.json` (template, parameters with last values, baseline time,
   counts) and, when a step was weighed above `act`, `risk.json` with that button's name at the same tier, so a replay
   is never weighed lower (risk points only raise, ADR 0048). Recipes are deduplicated by site + intent (the request's
   words without the parameters) + parameter names: the same kind of request refreshes one recipe. At most 60 are
   kept; the least recently updated go first. `DOOL2_RECIPES=0` turns capture off.
3. **Replay runs whole.** `skills[id].replay(args)` runs every step in one `code` call, on the kit's recipe runner
   (`kit.recipe`): no AI round trip between the steps. Before each acted-on ref the runner takes a snapshot, checks
   the page matches the recorded one (origin + path, id-like path parts as `*`, no query), and finds the element by
   role and name (the same ref when it still names it, which the browser's stable refs make the common case). When
   the page or the element differs, or a step throws, the replay returns `{ ok: false, recipe: 'stopped', step, of,
   changed, page }`: which step, what was expected, what the page shows now. The AI carries on from that point. Every
   acting call still goes through the same gated page bridge and approval gate as code the AI writes.

## Why

- It removes the largest cost (the AI round trip per step) for the repeated part of a request, without a new tool:
  a recipe is a skill function, offered like any other.
- It learns from what each person's requests actually needed, on sites no one wrote a skill for.
- It fails soft: a recipe that no longer fits stops at the first difference and hands the AI the page as it is, so a
  changed site costs one snapshot, not a wrong action.
- Considered: replaying v1-style tool steps (refs change, nothing to re-check against), recording raw coordinates
  (breaks on any layout change), and asking the AI to write the parameterized function itself (an extra round trip on
  every successful turn, and it would guess what varies).

## Consequences

- `TurnResult` carries `codeRuns`; `SkillFunction` carries `recipe`; the kit gains `recipe` and `samePage`.
- Recipe folders hold code the AI wrote, element names, site paths and the person's last 3 requests (120 characters
  each, redacted), on this PC only. Threat model T39.
- Parameter detection is a heuristic: a word of the request that also appears in a fixed literal can become a
  parameter it should not be. The replay then uses this request's word there; a wrong page shows as a stop.
- Revisit with the numbers: offered/hit/miss counts and time saved per recipe (the follow-up wires offering and the
  metric events), and the speed harness.

## Follow-up (2026-11-29): offering and metrics

1. **Offer.** The daemon adds the kept recipes (`RecipeBook.skills()`, loaded from `recipes/` as `user-local` skills)
   to each turn's skills. A matched recipe rides on the message only when the message reads like one of its requests
   (shared character pairs, `RECIPE_MIN_LIKE` 0.34, as v1 measured in ADR 0044); at most 2 do. Its function is listed
   as `skills["recipe-…"].replay(args)` with a note that it runs the earlier steps whole and stops where the page
   differs. The AI decides whether to call it.
2. **Count.** The kit's recipe runner reports its end through `__dool2_note`, a sandbox global that takes plain JSON
   (at most 2,000 characters), returns nothing and reaches nothing on the host; the engine turns it into `recipe`
   transcript items: `offered` (with the likeness), `hit` (`ms`, and `savedMs` = the time the AI took for those steps
   when the recipe was learned minus the replay's time) and `miss` (`step`, `reason`: page, element, gate or error).
   They stream as `recipe` events from the daemon and land in `TurnResult.recipes`. Code could fake a note; it only
   changes these counts.
3. **Adapt.** `recipe.json` counts offered, hits, misses and time saved. A stop because the gate held a step for the
   person is not a miss. A recipe that stopped 3 times and more often than it got through is forgotten. A turn that
   replayed a recipe is not captured again as a new recipe.
