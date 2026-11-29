# 0048. Skill shape: functions, data paths, risk points and block notes next to SKILL.md

- Status: Accepted
- Date: 2026-11-29
- Related: [0018 service connectors](0018-service-connectors.md), [0039 connector packs](0039-connector-packs.md),
  [0045 tools are shortcuts](0045-tools-are-shortcuts.md), [0046 built-in browser](0046-built-in-browser.md),
  [0047 autonomy levels](0047-autonomy-levels.md)

## Context

v1 described each service as typed tools with fixed engine steps (`skills/<id>/tools.json`). v2 has one broad
`code` hand and site skills (`SKILL.md`, resolved by tab URL and Korean keywords) that only carry tips. The v1
knowledge that made common paths fast (which internal endpoint lists orders, which button spends money, which screen
means the site blocked us) had nowhere to live in v2.

## Decision

A skill stays a folder whose only required file is `SKILL.md`. It may add:

- `functions/<name>.js`: one `async function <name>(args)` per file. Exposed in the sandbox as
  `skills.<id>.<name>(args)`, only for the skills resolved for the turn. Each body is closed over the same gated
  `page` bridge and a pure helper `kit`, so a function is a shortcut the brain may call or ignore, never a way
  around the gate.
- `data.json`: data paths (GET only, header names never values, where the useful part sits).
- `risk.json`: risk points (`pay`, `contact`, `delete`) by button text, page or endpoint glob, and where the amount
  is read. A point can only raise an action's tier; reads are never raised and nothing is lowered.
- `block.json`: engine preference (`builtin`, `chrome`, `any`), known block screens, login markers, the minimum
  interval between lookups and the usual login lifetime.

`SKILL.md` frontmatter gains `status: stable|draft`; a draft (converted or learned, untested) ranks at half score.
Each loaded skill records where it came from: `builtin` > `official-pack` > `user-local`. When two sources carry the
same id, the more trusted one wins, so a pack or a local folder can add sites but never replace a built-in skill.

## Consequences

Converted v1 knowledge has a reviewable home, and the gate gets site-specific risk facts without any skill being able
to weaken it. Skill functions run with the brain's own powers only; the shadowing of `vault`/`pc`/`fs` inside a
function is a convention, the gate is the boundary. `page.fetch` is a read in the sandbox's method table today, so a
data path's GET-only rule is a skill-format rule, not yet enforced at the bridge; revisit when the bridge gates
non-GET fetches.

## Follow-up (2026-11-29): learned drafts get the sibling files

Learn-by-watching (ADR 0046) drafted only a `SKILL.md` that listed the endpoints it saw in prose, so the next run still
had to work the data path out. A learned draft now also carries, from every internal API call seen on the site across
its turns (`@dool2/skill-learn` `draftSkillFiles`):

- `data.json`: each same-site JSON `GET` that answered 2xx, with path parts that look like ids as `*`, the header
  **names** the page sent (cookie, authorization and token headers are dropped by the recorder; values are never
  kept) and the query parameter **names** it used (secret-looking names such as `token`, `key`, `code` dropped; values
  never kept). The recorder now keeps those query names (`CapturedApiCall.queryNames`).
- `functions/<name>.js` (`@draft`, at most 8): one function per data path that reads it with `kit.getJson` under the
  person's session, the varying path parts and the query names as inputs, so the next run reads the data in one call.
- `risk.json`: a raise-only point per endpoint the page wrote to (`POST`/`PUT`/`PATCH` → `contact`, a pay-looking path
  → `pay`, `DELETE` → `delete`), so an action sent there is never weighed lower than that.

They travel with the draft (`DraftedSkill.files`) into the review list and into a pack (`toPackFiles`).
