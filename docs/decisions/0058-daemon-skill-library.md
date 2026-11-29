# 0058. The daemon reads skills from one live library: built-in, signed pack, and the person's own

- Status: Accepted
- Date: 2026-11-29
- Related: [0039 connector packs](0039-connector-packs.md), [0046 built-in browser](0046-built-in-browser.md)
  (learn-by-watching), [0048 skill shape](0048-skill-shape.md), [0050 context and prompt cache](0050-context-and-prompt-cache.md)

## Context

The engine already resolves skills per turn (tab URL and message keywords), injects the matched SKILL.md text,
exposes `skills.<id>.<fn>` in the sandbox and raises gate tiers from `risk.json`. `@dool2/skill-sdk` has a
`SkillLibrary` over several roots and `@dool2/packs` verifies signed packs. But the daemon never built a library: it
handed only the built-in `login` hints to the vault, so no turn ever saw a skill, no pack was ever taken, and an
approved learn-by-watching draft went nowhere (the desktop button reported `wired: false`).

## Decision

1. **One library per daemon, four roots, most trusted first** (`apps/agentd/src/skills.ts`):
   built-in (`@dool2/skills`), the official pack (`<data>/skills/pack`), a pack verified with a configured key that is
   not the official one (`<data>/skills/pack-local`, trusted like a local skill), and the person's approved drafts
   (`<data>/skills/local`). The recipes kept from requests that got done (`<data>/recipes`, ADR 0055) keep their own
   reader, which counts their hits, and are added to each turn's skills next to the library. Same id in two roots: the more trusted copy wins, so a pack or a local folder can add
   sites but never replace a skill the app ships with.
2. **Read every turn, reloaded on change.** `Agentd` takes the library as its skill provider and reads `skills()` at
   the start of each turn. Installing a pack or approving a draft calls `reload()`, so the change applies from the
   next turn without a restart. The vault reads `login` hints from the same library.
3. **Approving a draft writes a user-local skill.** `Agentd.approveDraft(id)` writes the draft's SKILL.md to
   `<data>/skills/local/<id>/` (or `<id>-local` when a more trusted skill already uses the id) and reloads;
   `discardDraft(id)` drops it. The desktop IPC and `POST /drafts/approve|discard` call these. A draft stays on this
   PC; sharing still goes through a maintainer who signs a pack.
4. **Packs arrive on their own** (`pack-update.ts`): the daemon checks the release feed a minute after start and
   every 6 hours, verifies the signature (embedded official key, or `DOOL2_PACK_KEY`), refuses an older or equal
   pack, writes the full snapshot into a staging folder, swaps it in and reloads. A pack verified with the official
   key goes to `pack`; one verified with a configured key goes to `pack-local`. The feed is one signed
   `@dool2/packs` file in the `connectors` release: `skills-pack-beta.json` for test PCs, built by
   `.github/workflows/skill-packs.yml` (`scripts/skill-pack-build.mjs`) on every merge to main that changes
   `packages/skills/skills`, and `skills-pack.json` for everyone after the workflow's promote run.
   `DOOL2_PACK_CHANNEL=stable|beta|off` and `DOOL2_PACK_URL` choose the feed.

## Why

The pieces were built and tested on their own; the gap was only the wiring. Keeping trust order in the merge (not in
each caller) means a downloaded skill can never shadow a built-in one, whichever path loaded it. A skill can only
raise a gate tier (risk points), never lower one, so a pack cannot let a payment skip approval (threat model T12).

## Consequences

- Every turn now sees the 87 built-in skills; matched skill text grows the prompt only when it matches.
- A broken SKILL.md in a pack keeps that root's previous skills (`SkillLibrary.reload`), so a bad pack cannot empty
  the library.
- Matched skill text changes with the tab and the message; how that stays out of the cached prefix is ADR 0059.
