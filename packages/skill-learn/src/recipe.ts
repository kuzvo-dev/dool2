/**
 * Recipe capture (ADR 0055): when a turn got the request done (the finish check passed), keep the `code` snippets
 * that did the work as a user-local skill function, so the next request like it runs them whole in the sandbox with
 * no AI round trip between the steps.
 *
 * What a captured recipe is:
 *   - The successful `code` runs of the turn, in order, minus pure look-arounds in the middle (a run that only read
 *     the page and kept nothing for later).
 *   - Every ref literal a run acted on (`page.click('e12')`) is rewritten to `await __rx.ref('e12', { role, name,
 *     url })`: on replay the element is found again by its role and visible name on a page like the recorded one,
 *     and the run stops with what changed when it is not there.
 *   - Literals that came from the person's words (a search word, a date, a quoted name) become parameters
 *     (`args.q`), so the next request passes its own words.
 *   - Recipes are deduplicated by site + intent: the request with its parameters taken out, and the parameter names.
 *
 * Nothing secret is kept: code the brain wrote sees only masked vault summaries, and typed passwords go through
 * vault fills by opaque id, never as literals. Runs that touched the vault are not captured at all (a login is the
 * vault's job on the next run, not the recipe's), and the request text kept is redacted.
 *
 * Pure: no filesystem here. The daemon writes the returned files into the user-local skills folder.
 */

import { createHash } from 'node:crypto'
import { baseDomain, hostGlobs, serializeFrontmatter } from './draft.js'
import { defaultRedactor } from './redact.js'

/** The node a ref named when the run acted on it (mirrors @dool2/engine CodeRunTarget). */
export interface RecipeTarget {
  role: string
  name?: string
  url?: string
}

/** One `code` call of the turn (mirrors @dool2/engine CodeRun; kept structural so this package needs no engine). */
export interface RecipeRun {
  code: string
  ok: boolean
  startedAt: number
  ms: number
  acts: number
  refs: Record<string, RecipeTarget>
  urlBefore?: string
  urlAfter?: string
  risky: { tier: string; name?: string; label: string }[]
}

/** What the capture reads from a finished turn. */
export interface RecipeTurn {
  /** The person's request. */
  request: string
  /** The active tab when the request came, if any. */
  url?: string
  /** The finish-check outcome of the turn's last check; only `pass` is captured. */
  finish?: 'pass' | 'continue' | 'skip' | 'stuck'
  /** The turn's code calls, in order. */
  runs: RecipeRun[]
  /** Approvals still waiting at the end of the turn; a turn waiting on the person is not done. */
  pendingApprovals?: number
  /** Unix ms, for the metadata. */
  now?: number
}

/** One parameter of a recipe: its name and the value it had in the request it was learned from. */
export interface RecipeParam {
  name: string
  example: string
}

/** The metadata kept next to the function (`recipe.json`). Counts grow as the recipe is offered and replayed. */
export interface RecipeMeta {
  version: 1
  id: string
  /** The dedupe key: site + intent + parameter names. */
  key: string
  host: string
  /** The request with its parameters as `{name}`, e.g. `find {q} and add to cart`. */
  template: string
  /** The last few requests it was learned from (redacted, newest last). */
  requests: string[]
  params: RecipeParam[]
  /** Steps (code runs) the function replays. */
  steps: number
  /** How long those steps took when the AI did them (first run start to last run end), ms. */
  baselineMs: number
  createdAt: number
  updatedAt: number
  /** Turns that captured this recipe (the first one included). */
  seen: number
  /** Turns it was offered on, replays that reached the end, replays that stopped, and time saved by the hits. */
  offered: number
  hits: number
  misses: number
  savedMs: number
}

/** A captured recipe: the skill id and the files of its user-local skill folder. */
export interface CapturedRecipe {
  id: string
  meta: RecipeMeta
  /** `SKILL.md`, `functions/replay.js`, `recipe.json`, and `risk.json` when a step was weighed above `act`. */
  files: Record<string, string>
}

/** The function name every recipe skill exposes. */
export const RECIPE_FUNCTION = 'replay'
/** Most requests kept on a recipe. */
const MAX_REQUESTS = 3
/** Longest request text kept, in characters. */
const MAX_REQUEST_CHARS = 120

const REF = /^(?:f\d+)?e\d+$/
/** A letter or digit next to a match means the match is inside a longer word. */
const WORD = /[\p{L}\p{N}]/u

/**
 * Capture a recipe from a finished turn, or `undefined` when the turn is not one to keep: the finish check did not
 * pass, an approval is still waiting, no code run touched the page, or a run used the vault.
 * `previous` is the recipe already stored under the same id (its counts carry over).
 */
export function captureRecipe(turn: RecipeTurn, previous?: RecipeMeta): CapturedRecipe | undefined {
  if (turn.finish !== 'pass') return undefined
  if ((turn.pendingApprovals ?? 0) > 0) return undefined
  const okRuns = turn.runs.filter((r) => r.ok)
  if (okRuns.length === 0) return undefined
  if (okRuns.some((r) => /\bvault\s*\./.test(r.code))) return undefined
  // A turn that replayed a recipe is already counted on that recipe; it is not learned again as a new one.
  if (okRuns.some((r) => /\bskills\s*\[\s*["'`]recipe-/.test(r.code))) return undefined
  if (!okRuns.some((r) => /\bpage\s*\.|\bskills\s*[.[]/.test(r.code))) return undefined

  const kept = okRuns.filter((r, i) => i === okRuns.length - 1 || !isLookAround(r))
  const host = hostOf(kept, turn.url)
  if (!host) return undefined
  // An address or a one-label host (127.0.0.1, localhost) is its own site; baseDomain would cut it apart.
  const base = /^[\d.]+$|^\[|^[^.]+$/.test(host) ? host : baseDomain(host)

  // Parameters: literals in the code that came from the person's words.
  const uiNames = new Set(kept.flatMap((r) => Object.values(r.refs).flatMap((t) => (t.name ? [t.name] : []))))
  const candidates = requestCandidates(turn.request)
  const params = new Map<string, RecipeParam>()
  const steps = kept.map((run) => rewriteRun(run, candidates, uiNames, params))
  const paramList = [...params.values()]

  const template = templateOf(turn.request, paramList)
  const intent = intentTokens(template)
  const key = `${base}|${intent.join(' ')}|${paramList.map((p) => p.name).join(',')}`
  const id = `recipe-${slug(base)}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`

  const first = kept[0] as RecipeRun
  const last = kept[kept.length - 1] as RecipeRun
  const now = turn.now ?? Date.now()
  const request = defaultRedactor(turn.request.trim()).slice(0, MAX_REQUEST_CHARS)
  const meta: RecipeMeta = {
    version: 1,
    id,
    key,
    host: base,
    template: defaultRedactor(template).slice(0, MAX_REQUEST_CHARS),
    requests: [...(previous?.requests ?? []).filter((r) => r !== request), request].slice(-MAX_REQUESTS),
    params: paramList.map((p) => ({ name: p.name, example: defaultRedactor(p.example) })),
    steps: steps.length,
    baselineMs: Math.max(0, last.startedAt + last.ms - first.startedAt),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    seen: (previous?.seen ?? 0) + 1,
    offered: previous?.offered ?? 0,
    hits: previous?.hits ?? 0,
    misses: previous?.misses ?? 0,
    savedMs: previous?.savedMs ?? 0,
  }
  // A recipe that worked before keeps the faster baseline it was measured against only if this run was slower;
  // the time saved is always against what the AI took when it did the work by hand.
  if (previous && previous.baselineMs > 0) meta.baselineMs = Math.min(meta.baselineMs, previous.baselineMs)

  const files: Record<string, string> = {
    'SKILL.md': skillMarkdown(meta, intent),
    [`functions/${RECIPE_FUNCTION}.js`]: functionSource(meta, steps),
    'recipe.json': `${JSON.stringify(meta, null, 2)}\n`,
  }
  const risk = riskPoints(kept, base)
  if (risk) files['risk.json'] = `${JSON.stringify(risk, null, 2)}\n`
  return { id, meta, files }
}

// --- which runs ---------------------------------------------------------------------------------------------------

/** A run that only read the page and kept nothing for later: dropped unless it is the last one. */
function isLookAround(run: RecipeRun): boolean {
  if (run.acts > 0) return false
  if (/\bglobalThis\b|\bresult\s*=/.test(run.code)) return false
  // A bare assignment (no const/let/var) keeps a value in the sandbox scope for a later run.
  for (const line of run.code.split('\n')) {
    const t = line.trim()
    if (/^(const|let|var)\s/.test(t)) continue
    if (/^[A-Za-z_$][\w$]*\s*=[^=]/.test(t)) return false
  }
  return true
}

/** The site a recipe belongs to: the first goto target, else the first page a run acted on, else the tab. */
function hostOf(runs: RecipeRun[], tab: string | undefined): string | undefined {
  for (const run of runs) {
    const m = /\bpage\s*\.\s*goto\s*\(\s*(['"`])(https?:\/\/[^'"`]+)\1/.exec(run.code)
    const h = m?.[2] ? hostname(m[2]) : undefined
    if (h) return h
    for (const url of [run.urlBefore, ...Object.values(run.refs).map((t) => t.url)]) {
      const u = url ? hostname(url) : undefined
      if (u) return u
    }
  }
  return tab ? hostname(tab) : undefined
}

function hostname(url: string): string | undefined {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : undefined
  } catch {
    return undefined
  }
}

// --- parameters ---------------------------------------------------------------------------------------------------

/** Hangul syllable test by code point (the source stays ASCII, ADR 0029). */
function isHangulSyllable(ch: string | undefined): boolean {
  const cp = ch?.codePointAt(0)
  return cp !== undefined && cp >= 0xac00 && cp <= 0xd7a3
}

/**
 * The strings in a request that may come back as literals in the code, longest first: quoted phrases, runs of 1-3
 * words, and a Hangul word with a trailing particle or ending of one or two syllables taken off.
 */
export function requestCandidates(request: string): string[] {
  const out = new Set<string>()
  for (const m of request.matchAll(/["'“‘「]([^"'”’」]{2,60})["'”’」]/g)) if (m[1]) out.add(m[1].trim())
  const words = request.split(/[\s,.!?;:()[\]{}"'“”‘’「」]+/).filter(Boolean)
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const phrase = words.slice(i, i + n).join(' ')
      if (phrase.length >= 2) out.add(phrase)
      // The last word may carry a Korean particle or ending fused onto it.
      const lastWord = words[i + n - 1] ?? ''
      for (let cut = 1; cut <= 2; cut++) {
        const stem = lastWord.slice(0, lastWord.length - cut)
        if (stem.length < 1 || !isHangulSyllable(lastWord[lastWord.length - cut])) break
        const p = [...words.slice(i, i + n - 1), stem].join(' ')
        if (p.length >= 2) out.add(p)
      }
    }
  }
  return [...out].sort((a, b) => b.length - a.length)
}

/** One code run rewritten for replay: refs found again by role and name, request literals as parameters. */
interface RewrittenRun {
  code: string
  /** The snippet is a statement list (its value is `return`ed or left in `result`), not one expression. */
  statement: boolean
}

function rewriteRun(
  run: RecipeRun,
  candidates: string[],
  uiNames: Set<string>,
  params: Map<string, RecipeParam>,
): RewrittenRun {
  const literals = scanStringLiterals(run.code)
  let code = ''
  let at = 0
  for (const lit of literals) {
    code += run.code.slice(at, lit.start)
    at = lit.end
    const raw = run.code.slice(lit.start, lit.end)
    const target = REF.test(lit.value) ? run.refs[lit.value] : undefined
    if (target) {
      code += `await __rx.ref(${raw}, ${JSON.stringify(wantOf(target))})`
      continue
    }
    code += parameterize(raw, lit, candidates, uiNames, params)
  }
  code += run.code.slice(at)
  return { code, statement: !isExpression(run.code) }
}

/** What the replay looks for: the role, the visible name, and the page as a pattern (ids in the path vary). */
function wantOf(t: RecipeTarget): RecipeTarget {
  return {
    role: t.role,
    ...(t.name !== undefined ? { name: t.name } : {}),
    ...(t.url ? { url: pagePattern(t.url) } : {}),
  }
}

/** A page address as a pattern: origin + path, path parts that look like ids become `*`, no query. */
export function pagePattern(url: string): string {
  try {
    const u = new URL(url)
    const path = u.pathname
      .split('/')
      .map((part) => (/\d{3,}|^[0-9a-f-]{16,}$|^[A-Za-z0-9_-]{24,}$/.test(part) ? '*' : part))
      .join('/')
    return `${u.origin}${path}`
  } catch {
    return url
  }
}

/** Replace the parts of one string literal that came from the request with `${args.<name>}`. */
function parameterize(
  raw: string,
  lit: StringLiteral,
  candidates: string[],
  uiNames: Set<string>,
  params: Map<string, RecipeParam>,
): string {
  if (lit.template || uiNames.has(lit.value) || lit.value.length < 2) return raw
  const pieces: { from: number; to: number; name: string; encoded: boolean }[] = []
  for (const cand of candidates) {
    for (const [form, encoded] of [
      [cand, false],
      [encodeURIComponent(cand), true],
    ] as const) {
      if (encoded && form === cand) continue
      let from = lit.value.indexOf(form)
      while (from !== -1) {
        const to = from + form.length
        // Whole words only: 'add' in the request is not the start of 'added' in the code.
        const whole = !WORD.test(lit.value[from - 1] ?? '') && !WORD.test(lit.value[to] ?? '')
        if (whole && !pieces.some((p) => from < p.to && to > p.from)) {
          const name = paramName(lit.value, from, cand, params)
          pieces.push({ from, to, name, encoded })
          if (!params.has(name)) params.set(name, { name, example: cand })
        }
        from = lit.value.indexOf(form, to)
      }
    }
  }
  if (pieces.length === 0) return raw
  pieces.sort((a, b) => a.from - b.from)
  let out = '`'
  let at = 0
  for (const p of pieces) {
    out += templateText(lit.value.slice(at, p.from))
    out += p.encoded ? `\${encodeURIComponent(args.${p.name})}` : `\${args.${p.name}}`
    at = p.to
  }
  return `${out + templateText(lit.value.slice(at))}\``
}

/** Text inside a template literal: escape backslashes, backticks and `${`. */
function templateText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
}

/**
 * A parameter name: the query key the value sits under (`?q=...` -> `q`), else `text`, `text2`, ... The same request
 * word keeps the same name everywhere it appears.
 */
function paramName(value: string, at: number, cand: string, params: Map<string, RecipeParam>): string {
  for (const p of params.values()) if (p.example === cand) return p.name
  const key = /[?&]([A-Za-z_][A-Za-z0-9_]{0,20})=$/.exec(value.slice(0, at))?.[1]
  let base = key && !/^(args|kit|page|skills)$/.test(key) ? key : 'text'
  if (/^\d+$/.test(cand) && base === 'text') base = 'number'
  let name = base
  for (let i = 2; params.has(name) && params.get(name)?.example !== cand; i++) name = `${base}${i}`
  return name
}

/** The request with each parameter's example replaced by `{name}`. */
function templateOf(request: string, params: RecipeParam[]): string {
  let t = request.trim()
  for (const p of [...params].sort((a, b) => b.example.length - a.example.length))
    t = t.split(p.example).join(`{${p.name}}`)
  return t
}

/** The words of a template that say what the request is for (the parameters taken out), sorted. */
function intentTokens(template: string): string[] {
  const words = template
    .replace(/\{[A-Za-z0-9_]+\}/g, ' ')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2)
  return [...new Set(words)].sort()
}

// --- the JS scan --------------------------------------------------------------------------------------------------

interface StringLiteral {
  start: number
  end: number
  value: string
  /** A template literal with `${...}` inside: left as it is. */
  template: boolean
}

/**
 * The string literals of a snippet, by a small scanner that knows strings, template literals and comments. A regex
 * literal holding a quote can confuse it; then the scan stops early and the rest of the snippet is kept as written
 * (it still replays, only with fewer parameters).
 */
export function scanStringLiterals(code: string): StringLiteral[] {
  const out: StringLiteral[] = []
  let i = 0
  while (i < code.length) {
    const c = code[i]
    const next = code[i + 1]
    if (c === '/' && next === '/') {
      const nl = code.indexOf('\n', i)
      i = nl === -1 ? code.length : nl
      continue
    }
    if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2)
      i = close === -1 ? code.length : close + 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      let value = ''
      let template = false
      let closed = false
      while (j < code.length) {
        const d = code[j] as string
        if (d === '\\') {
          value += unescapeChar(code[j + 1] ?? '')
          j += 2
          continue
        }
        if (c === '`' && d === '$' && code[j + 1] === '{') template = true
        if (d === c) {
          closed = true
          break
        }
        if (d === '\n' && c !== '`') break
        value += d
        j++
      }
      if (!closed) return out
      out.push({ start: i, end: j + 1, value, template })
      i = j + 1
      continue
    }
    i++
  }
  return out
}

function unescapeChar(ch: string): string {
  return ch === 'n' ? '\n' : ch === 't' ? '\t' : ch === 'r' ? '\r' : ch
}

/** Whether the snippet compiles as one expression (the sandbox runs it in that form first). Compiled, never run. */
function isExpression(code: string): boolean {
  try {
    new Function(`return (async () => (\n${code}\n))`)
    return true
  } catch {
    return false
  }
}

// --- the files ----------------------------------------------------------------------------------------------------

/** The generated `functions/replay.js`: every step on the kit's recipe runner. */
function functionSource(meta: RecipeMeta, steps: RewrittenRun[]): string {
  const params = meta.params
  const doc = [
    '/**',
    ` * Redo an earlier request on ${meta.host} in one call, with no AI step between its ${meta.steps} steps: ${oneLine(meta.template)}`,
    ' * @draft @recipe learned from a request that passed the finish check. Each step finds its elements again by role and',
    ' * name; when the page differs it stops and returns what changed (ok: false, recipe: "stopped").',
    ' * @param {object} args',
    ...params.map(
      (p) =>
        ` * @param {string} args.${p.name} this request's value (last time: ${oneLine(JSON.stringify(p.example))})`,
    ),
    ' */',
  ]
  const body = steps.map((s, i) => {
    const n = i + 1
    const inner = s.statement ? `{\n${indent(s.code)}\n    }` : `(\n${indent(s.code)}\n    )`
    const call = `await __rx.step(${n}, async () => ${inner}, ${s.statement})`
    return n === steps.length ? `    return __rx.done(${call})` : `    ${call}`
  })
  return `${[
    ...doc,
    `async function ${RECIPE_FUNCTION}(args = {}) {`,
    `  const __rx = kit.recipe(page, ${JSON.stringify(meta.id)}, ${meta.steps}, args, ${JSON.stringify(params.map((p) => p.name))})`,
    '  if (__rx.missing) return __rx.missing',
    '  try {',
    ...body,
    '  } catch (err) {',
    '    return await __rx.stopped(err)',
    '  }',
    '}',
  ].join('\n')}\n`
}

function indent(code: string): string {
  return code
    .split('\n')
    .map((l) => `      ${l}`)
    .join('\n')
}

function oneLine(s: string): string {
  return s.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim()
}

/** The SKILL.md of a recipe: matched by the site and the request's words, a draft until a person keeps it. */
function skillMarkdown(meta: RecipeMeta, intent: string[]): string {
  const fm = serializeFrontmatter({
    name: `Recipe ${meta.host}: ${meta.template}`.slice(0, 120),
    description: `Steps that got "${meta.template}" done on ${meta.host} before`,
    site: [meta.host],
    autoInject: { url: hostGlobs(meta.host), keywords: intent },
  })
  const call = `skills[${JSON.stringify(meta.id)}].${RECIPE_FUNCTION}({ ${meta.params.map((p) => `${p.name}: ...`).join(', ')} })`
  const body = [
    `An earlier request like this one was done on ${meta.host} with ${meta.steps} code steps: "${meta.requests.at(-1) ?? meta.template}".`,
    '',
    `\`${call}\` runs those steps again in one code call, with this request's values. It checks each element and page`,
    'as it goes and stops where the site differs, returning what changed; carry on from there. Use it when this request is',
    'the same kind of task; work as usual when it is not.',
  ].join('\n')
  return `${fm.replace(/\n---$/, '\nstatus: draft\n---')}\n${body}\n`
}

/** Risk points for the steps the gate weighed above `act`, so a replay can never be weighed lower (raise-only). */
function riskPoints(runs: RecipeRun[], base: string): { points: object[] } | undefined {
  const points: object[] = []
  const seen = new Set<string>()
  for (const run of runs) {
    for (const r of run.risky) {
      if (!r.name || !['pay', 'contact', 'delete'].includes(r.tier)) continue
      const k = `${r.tier}|${r.name}`
      if (seen.has(k)) continue
      seen.add(k)
      points.push({
        effect: r.tier,
        text: `^\\s*${r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`,
        on: `*.${base}/*`,
        note: 'recipe: the gate weighed this step as it is when the recipe was learned',
      })
    }
  }
  return points.length > 0 ? { points } : undefined
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'site'
  )
}
