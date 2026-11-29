# @dool2/skill-sdk

The skill system core. Site knowledge in Dool2 lives as skills (a `SKILL.md`
file plus functions), delivered as signed resource packs. This package parses a
skill's frontmatter and resolves **which** site skills to auto-inject into a
turn, so only the relevant one reaches the brain instead of the whole library.

It is pure and dependency-free: no network, no filesystem in the core. The
optional directory loader lives behind the `./loader` entry point.

## What it does

| Export                                                   | Description                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseSkillMarkdown(md)`                                 | Parse a `SKILL.md` string into `{ frontmatter, body }`. Typed frontmatter: `name`, `description`, `site?`, `autoInject? { url?, keywords? }`, `regions?`, `disabled?`, `login? { username?, password?, submit?, totp? }`. Tiny built-in YAML-subset parser (no dependency). |
| `resolveSkills(input, skills, options?)`                 | Score each skill by URL glob match on the tab URL and by whole-word keyword match in the user's message, returning the matches sorted by score with the reasons.                                                                                                            |
| `urlMatchScore` / `keywordMatchScore`                    | The two scoring helpers, usable on their own.                                                                                                                                                                                                                               |
| `matchUrlGlob(url, pattern)`                             | URL-glob matcher: `*.gov.kr`, `coupang.com/np/*`, `coupang.com/*`.                                                                                                                                                                                                          |
| `tokenize(text)`                                         | Hangul-aware word tokenizer used by the keyword matcher.                                                                                                                                                                                                                    |
| `loadSkillsFromDir(dir)` (via `@dool2/skill-sdk/loader`) | Scan `<dir>/<id>/SKILL.md` and return parsed skills.                                                                                                                                                                                                                        |

## Keyword matching (Korean-first)

Korean writes a phrase without internal spaces and fuses particles and verb
endings onto a word (a stem keyword followed by a Korean ending becomes one
token). The matcher tokenizes on non-letter/digit boundaries, then accepts a
keyword when it is a whole token, or when it is the **start** of a token whose
next character is Hangul (a particle or ending). So a payment stem matches even
when an ending is fused onto it, while a Latin keyword stays a strict whole word
(`pay` does not match inside `payment`), and a keyword that appears only in the
middle of a bigger token does not falsely match. The exact Korean examples live
in the resolver tests.

## How the daemon uses it later

On each turn the daemon calls `resolveSkills({ url, message }, skills)` with the
active tab URL and the user's message. The top match's `SKILL.md` body is
injected into the turn's context (its tips and block map), and its functions
become available to the `code` tool. Skills that do not match are never loaded,
keeping the prompt small. Korean keyword lists are **data** and live in each
skill's frontmatter, not in this package's code.

## The `login` block (vault field hints)

A skill may name the fields to fill for a login on its site:

```yaml
login:
  username: # role+name hint
    name: 아이디
    role: textbox
  password: 비밀번호 # bare string == { name: 비밀번호 }
  submit: # clicked after the fields are filled
    name: 로그인
    role: button
  totp: # the one-time-code field, when the site asks for one
    name: 인증번호
    role: textbox
```

Each field is either a `selector` (a robust CSS selector or snapshot ref, used
as-is) or a role+name hint (`name` is the visible/accessible label — Korean
names are data and belong here, not in a locale, per ADR 0029). A bare string is
shorthand for `{ name }`. Only `password` is required for a fill.

The **vault** (daemon-side, `apps/agentd`) reads these hints for the skill that
matches the real tab URL, locates the fields on the page's accessibility
snapshot, and types the stored secret straight in — the AI never sees the
password, TOTP seed or code. The fill still passes URL binding (the login fills
only on its own site, over http(s)) and the account's agent-access policy.

**Data path first.** Prefer a login through the site's own API under the user's
live session (the `page.fetch` data path, ADR 0046) when one exists; the UI
`login` fill here is the fallback for sites that only offer a form. Human steps
(간편인증 / 공동인증서 / CAPTCHA) are always handed off to the person — the vault
fills only machine fields, never those.

## Skill shape: optional sibling files

A skill is a folder. Only `SKILL.md` is required; the rest are optional and
loaded by `loadSkillsFromDir` (broken parts are left out and listed in
`issues`, never crash the library):

```
<id>/
  SKILL.md           frontmatter + site tips
  functions/*.js     named functions for the code hand: skills.<id>.<name>(args)
  data.json          data paths (internal GET endpoints the site's pages call)
  risk.json          risk points (what spends money, contacts people, deletes)
  block.json         how the site blocks automation, pacing, login life
```

**Frontmatter `status`.** `stable` (default) or `draft`. A draft (converted or
learned, not yet tested on the real site) keeps `DRAFT_FACTOR` (0.5) of its
resolver score, so a stable skill with the same match outranks it.

**`functions/<name>.js`.** One `async function <name>(args) { ... }` per file,
named like the file. No `import`/`export`/`require` (the sandbox has none). The
first line of a leading `/** ... */` comment is the description shown to the
brain; `@draft` in it marks an untested function. `buildSkillsPrelude(skills)`
turns the functions of the skills **resolved for the turn** into one script the
engine runs in the turn's sandbox before the first `code` call. It defines a
frozen `skills` object; each function body runs in a closure that receives
`page` (the same gated page bridge the brain's own code uses) and `kit` (pure
helpers: `fill` for `{{name|filter}}` templates, `pick` for dotted paths,
`waitFor`, `has`, `find`, `stop`, `getJson`, `embedded`, `mapRows`,
`filterRows`, `clickText`, `typeInto`). `vault`, `pc` and `fs` are shadowed by
name; the real boundary is the gate, which weighs every acting call a function
makes exactly like one the brain wrote. Skills that did not match contribute no
code.

**`data.json`.**

```json
{
  "paths": [
    {
      "name": "orderList",
      "url": "https://shop.example/api/orders?page={{page}}",
      "method": "GET",
      "headers": ["x-requested-with"],
      "pick": "data.list",
      "notes": "price is in won; 20 rows per page"
    }
  ]
}
```

`method` must be `GET` (data paths read; writes go through the screen and the
gate). `headers` lists header **names** only, never values. `embedded` (e.g.
`script#__NEXT_DATA__`) marks JSON embedded in a page's HTML instead.

**`risk.json`.**

```json
{
  "points": [
    {
      "effect": "pay",
      "text": "결제하기|주문하기",
      "on": "shop.example/checkout*",
      "amount": { "text": "최종 결제 금액" }
    },
    { "effect": "contact", "endpoint": "shop.example/api/message/*" }
  ]
}
```

`effect` is `pay`, `contact` or `delete`. A point matches by `text` (regex on
the acted element's visible name, optionally scoped to pages matching `on`),
`endpoint` (URL glob of the page or the call target) or `selector` (a hint for
classifiers that see the DOM). `raiseTier(subject, risks)` returns the highest
of the base tier and every matched effect: **a skill can only raise a tier,
never lower it**, and reads are never raised.

**`block.json`.**

```json
{
  "engine": "chrome",
  "blocks": [{ "text": "Access Denied", "note": "blocks automation browsers" }],
  "loginMarkers": ["비밀번호 찾기"],
  "minIntervalSec": 300,
  "loginLifetimeMin": 60
}
```

`engine` is `builtin` (Dool2's own browser), `chrome` (the user's Chrome) or
`any`.

## Trust levels and reload

Each loaded skill records `meta.source`: `builtin` (ships with the app) >
`official-pack` (arrived in a pack signed with the official key) >
`user-local` (the user's own folder, learn-by-watching drafts).
`mergeSkillSources` keeps the most trusted copy when two sources carry the
same id, so a downloaded skill can add sites but never replace a built-in one;
the resolver also breaks score ties toward the more trusted source.

`new SkillLibrary([{ dir, source }, ...])` merges several roots; `reload()`
rescans them so the daemon can pick up a newly installed pack from the next
turn without restarting.
