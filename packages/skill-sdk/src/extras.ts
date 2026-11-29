/**
 * The optional sibling files of a skill, next to its `SKILL.md`:
 *
 *   <id>/SKILL.md          frontmatter + site tips (required)
 *   <id>/functions/*.js    named JS functions the code hand can call as `skills.<id>.<name>(args)`
 *   <id>/data.json         data paths: the site's own internal API endpoints (GET only) and what they return
 *   <id>/risk.json         risk points: which buttons or endpoints spend money, contact people or delete things
 *   <id>/block.json        how the site blocks automation: engine preference, block markers, pacing, login life
 *
 * Everything here is pure: parse and validate already-read text into typed values, collecting readable problems
 * instead of throwing, so one broken file never takes the whole library down. The filesystem part lives in the
 * loader. Korean labels inside these files are data (ADR 0029).
 *
 * Safety rule: a skill can only make the gate stricter. `risk.json` raises an action's tier (an act becomes pay),
 * never lowers it; see {@link raiseTier}. Skill functions get only the `page` bridge, so every acting call they make
 * goes through the same gate as code the brain writes itself.
 */

import { matchUrlGlob } from './url-glob.js'

// --- functions/*.js -------------------------------------------------------------------------------------------

/** One named function a skill exposes to the code hand. */
export interface SkillFunction {
  /** The function name, equal to the file name without `.js`, e.g. `orders`. */
  name: string
  /** The JS source: a single `async function <name>(args) { ... }` declaration. */
  source: string
  /** The first line of the leading doc comment, shown to the brain next to the call. */
  description?: string
  /** True when the doc comment carries `@draft` (converted or learned, not yet tested on the real site). */
  draft?: boolean
  /** True when the doc comment carries `@recipe`: steps learned from a request that got done (ADR 0055). */
  recipe?: boolean
}

/** A function name: a JS identifier starting with a lowercase letter. Also the file name stem. */
export const FUNCTION_NAME = /^[a-z][A-Za-z0-9_]{0,40}$/
/** Largest function source accepted, in characters. */
export const MAX_FUNCTION_SOURCE = 32_000

/**
 * Parse and check one `functions/<name>.js` file. The file must declare exactly the function its name says
 * (`async function orders(...)`), and may not use module syntax or reach for host modules: the code runs in the
 * QuickJS sandbox where none of that exists, and the check makes a pack that tries it fail at load time.
 */
export function parseSkillFunction(
  fileName: string,
  source: string,
): { fn?: SkillFunction; problems: string[] } {
  const problems: string[] = []
  const name = fileName.replace(/\.js$/, '')
  if (!fileName.endsWith('.js') || !FUNCTION_NAME.test(name)) {
    problems.push(`functions/${fileName}: the file name must be <name>.js with a lowercase JS identifier`)
    return { problems }
  }
  if (source.length > MAX_FUNCTION_SOURCE) {
    problems.push(`functions/${fileName}: longer than ${MAX_FUNCTION_SOURCE} characters`)
  }
  const decl = new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm')
  if (!decl.test(source)) {
    problems.push(`functions/${fileName}: must declare \`async function ${name}(args) { ... }\``)
  }
  if (/^\s*(import|export)\s/m.test(source) || /\brequire\s*\(/.test(source)) {
    problems.push(
      `functions/${fileName}: module syntax (import/export/require) is not available in the sandbox`,
    )
  }
  if (problems.length > 0) return { problems }
  const fn: SkillFunction = { name, source }
  const doc = /^\s*\/\*\*([\s\S]*?)\*\//.exec(source)?.[1]
  if (doc) {
    const lines = doc
      .split('\n')
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .filter((l) => l.length > 0)
    const first = lines.find((l) => !l.startsWith('@'))
    if (first) fn.description = first
    if (lines.some((l) => /^@draft\b/.test(l))) fn.draft = true
    if (lines.some((l) => /(^|\s)@recipe\b/.test(l))) fn.recipe = true
  }
  return { fn, problems }
}

// --- data.json --------------------------------------------------------------------------------------------------

/** One data path: an internal endpoint the site's own pages call, readable with the user's session. */
export interface DataPath {
  /** Short name, e.g. `orderList`. */
  name: string
  /** URL or URL template (`{{keyword|url}}` fills). A `*` marks a part that varies. */
  url: string
  /** Only GET: a data path is for reading. Writes go through the screen and the gate. */
  method: 'GET'
  /** Header NAMES the request needs (never values; the page session supplies cookies). */
  headers?: string[]
  /** Where the useful part sits in the JSON (dotted path, `*` across a list). */
  pick?: string
  /** How the data is embedded when it is not a JSON endpoint, e.g. `script#__NEXT_DATA__` in the page HTML. */
  embedded?: string
  /** Free notes on the response shape: field meanings, units, paging. */
  notes?: string
}

export interface SkillData {
  paths: DataPath[]
}

/** Parse `data.json`. Unknown keys are ignored; each problem names its path. */
export function parseSkillData(raw: unknown): { data?: SkillData; problems: string[] } {
  const problems: string[] = []
  if (!isObject(raw) || !Array.isArray(raw.paths)) {
    return { problems: ['data.json: expected { "paths": [ ... ] }'] }
  }
  const paths: DataPath[] = []
  raw.paths.forEach((p, i) => {
    const at = `data.json paths[${i}]`
    if (!isObject(p)) {
      problems.push(`${at}: not an object`)
      return
    }
    const name = str(p.name)
    const url = str(p.url)
    if (!name) problems.push(`${at}: needs a "name"`)
    if (!url) problems.push(`${at}: needs a "url"`)
    const method = p.method === undefined ? 'GET' : p.method
    if (method !== 'GET') problems.push(`${at}: method must be GET (data paths only read)`)
    if (!name || !url || method !== 'GET') return
    const entry: DataPath = { name, url, method: 'GET' }
    if (p.headers !== undefined) {
      const headers = strList(p.headers)
      if (!headers) problems.push(`${at}: headers must be a list of header names`)
      else if (headers.some((h) => !/^[A-Za-z0-9-]+$/.test(h))) {
        problems.push(`${at}: headers lists names only (letters, digits, dashes), never values`)
      } else entry.headers = headers
    }
    const pick = str(p.pick)
    if (pick) entry.pick = pick
    const embedded = str(p.embedded)
    if (embedded) entry.embedded = embedded
    const notes = str(p.notes)
    if (notes) entry.notes = notes
    paths.push(entry)
  })
  return { data: { paths }, problems }
}

// --- risk.json --------------------------------------------------------------------------------------------------

/** The gate tiers in rising order of how hard an action is to undo. Mirrors `ActionTier` in @dool2/core. */
export const TIER_ORDER = ['read', 'act', 'contact', 'delete', 'pay'] as const
export type TierLike = (typeof TIER_ORDER)[number]
/** What a risk point says an action does. */
export type RiskEffect = 'pay' | 'contact' | 'delete'

/** One risk point: an action on this site that is hard to undo. */
export interface RiskPoint {
  effect: RiskEffect
  /** Regex source matched against the acted element's visible name (button text), e.g. a site's checkout button label. */
  text?: string
  /** CSS selector of the element, as a hint for classifiers that can see the DOM. */
  selector?: string
  /** URL glob of an endpoint or page; an acting call while on (or sent to) it counts as this effect. */
  endpoint?: string
  /** URL glob that scopes `text`: the text only counts on these pages. */
  on?: string
  /** Where the amount is read: a label regex next to the amount on the page, or a JSON path in a response. */
  amount?: { text?: string; path?: string }
  /** Free note for people reviewing the skill. */
  note?: string
}

export interface SkillRisk {
  points: RiskPoint[]
}

const EFFECTS: readonly RiskEffect[] = ['pay', 'contact', 'delete']

/** Parse `risk.json`. A point needs an effect and at least one of `text`, `selector` or `endpoint`. */
export function parseSkillRisk(raw: unknown): { risk?: SkillRisk; problems: string[] } {
  const problems: string[] = []
  if (!isObject(raw) || !Array.isArray(raw.points)) {
    return { problems: ['risk.json: expected { "points": [ ... ] }'] }
  }
  const points: RiskPoint[] = []
  raw.points.forEach((p, i) => {
    const at = `risk.json points[${i}]`
    if (!isObject(p)) {
      problems.push(`${at}: not an object`)
      return
    }
    const effect = p.effect
    if (typeof effect !== 'string' || !EFFECTS.includes(effect as RiskEffect)) {
      // A skill may only raise a tier; "read" or "act" here would be an attempt to lower one.
      problems.push(`${at}: effect must be one of ${EFFECTS.join(', ')}`)
      return
    }
    const point: RiskPoint = { effect: effect as RiskEffect }
    const text = str(p.text)
    if (text) {
      if (isRegex(text)) point.text = text
      else problems.push(`${at}: text is not a valid regex`)
    }
    const selector = str(p.selector)
    if (selector) point.selector = selector
    const endpoint = str(p.endpoint)
    if (endpoint) point.endpoint = endpoint
    const on = str(p.on)
    if (on) point.on = on
    if (isObject(p.amount)) {
      const amount: { text?: string; path?: string } = {}
      const at2 = str(p.amount.text)
      if (at2) amount.text = at2
      const path = str(p.amount.path)
      if (path) amount.path = path
      if (amount.text || amount.path) point.amount = amount
    }
    const note = str(p.note)
    if (note) point.note = note
    if (!point.text && !point.selector && !point.endpoint) {
      problems.push(`${at}: needs text, selector or endpoint`)
      return
    }
    points.push(point)
  })
  return { risk: { points }, problems }
}

/** The facts about one acting call a risk point is matched against. */
export interface RiskSubject {
  /** The tier the base classifier gave the action. */
  tier: TierLike
  /** The acted element's visible name (button text), when known. */
  name?: string
  /** The page URL the action happens on. */
  pageUrl?: string
  /** The URL the action goes to (goto target, fetch URL). */
  targetUrl?: string
}

/** The result of {@link raiseTier}: the (possibly raised) tier and the points that matched. */
export interface RaisedTier {
  tier: TierLike
  matched: RiskPoint[]
}

const rank = (t: TierLike): number => TIER_ORDER.indexOf(t)

/**
 * Raise an action's tier with the risk points of the skills in play. Never lowers: the result is the highest of the
 * base tier and every matched point's effect. A `read` stays a read (reading never needs a signature); risk points
 * apply to acting calls only.
 */
export function raiseTier(subject: RiskSubject, risks: readonly SkillRisk[]): RaisedTier {
  let tier = subject.tier
  const matched: RiskPoint[] = []
  if (tier === 'read') return { tier, matched }
  for (const risk of risks) {
    for (const point of risk.points) {
      if (!pointMatches(point, subject)) continue
      matched.push(point)
      if (rank(point.effect) > rank(tier)) tier = point.effect
    }
  }
  return { tier, matched }
}

function pointMatches(point: RiskPoint, s: RiskSubject): boolean {
  if (point.endpoint) {
    for (const url of [s.targetUrl, s.pageUrl]) {
      if (url && matchUrlGlob(url, point.endpoint)) return true
    }
  }
  if (point.text && s.name) {
    if (point.on && !(s.pageUrl && matchUrlGlob(s.pageUrl, point.on))) return false
    try {
      if (new RegExp(point.text, 'i').test(s.name)) return true
    } catch {
      return false
    }
  }
  return false
}

// --- block.json -------------------------------------------------------------------------------------------------

/** Which browser a site works best in. `builtin` = Dool2's own browser, `chrome` = the user's Chrome. */
export type EnginePreference = 'builtin' | 'chrome' | 'any'

/** One known blocking point: text the site shows when it refuses automation, and what to do. */
export interface BlockPoint {
  /** Regex source matched against the page text. */
  text: string
  /** What it means / what helps (read by the brain). */
  note?: string
}

export interface SkillBlock {
  engine?: EnginePreference
  /** Known blocking screens. */
  blocks?: BlockPoint[]
  /** Text that shows the login screen (the session ran out). */
  loginMarkers?: string[]
  /** Leave at least this many seconds between two lookups on the site. */
  minIntervalSec?: number
  /** How long a login usually lasts before the site asks again, in minutes. */
  loginLifetimeMin?: number
  /** Free note. */
  note?: string
}

const ENGINES: readonly EnginePreference[] = ['builtin', 'chrome', 'any']

/** Parse `block.json`. */
export function parseSkillBlock(raw: unknown): { block?: SkillBlock; problems: string[] } {
  const problems: string[] = []
  if (!isObject(raw)) return { problems: ['block.json: expected an object'] }
  const block: SkillBlock = {}
  if (raw.engine !== undefined) {
    if (typeof raw.engine === 'string' && ENGINES.includes(raw.engine as EnginePreference)) {
      block.engine = raw.engine as EnginePreference
    } else problems.push(`block.json: engine must be one of ${ENGINES.join(', ')}`)
  }
  if (raw.blocks !== undefined) {
    if (!Array.isArray(raw.blocks)) problems.push('block.json: blocks must be a list')
    else {
      const blocks: BlockPoint[] = []
      raw.blocks.forEach((b, i) => {
        const text = isObject(b) ? str(b.text) : undefined
        if (!text || !isRegex(text)) {
          problems.push(`block.json blocks[${i}]: needs a valid regex "text"`)
          return
        }
        const point: BlockPoint = { text }
        const note = isObject(b) ? str(b.note) : undefined
        if (note) point.note = note
        blocks.push(point)
      })
      if (blocks.length > 0) block.blocks = blocks
    }
  }
  if (raw.loginMarkers !== undefined) {
    const markers = strList(raw.loginMarkers)
    if (!markers || markers.some((m) => !isRegex(m))) {
      problems.push('block.json: loginMarkers must be a list of regex sources')
    } else block.loginMarkers = markers
  }
  for (const key of ['minIntervalSec', 'loginLifetimeMin'] as const) {
    const v = raw[key]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
      problems.push(`block.json: ${key} must be >= 0`)
    else block[key] = v
  }
  const note = str(raw.note)
  if (note) block.note = note
  return { block, problems }
}

// --- recipe.json ------------------------------------------------------------------------------------------------

/**
 * What the engine reads from a recipe's `recipe.json` (ADR 0055): the requests it was learned from (to tell whether
 * this message is the same kind of request) and how long its steps took when the AI did them (to count time saved).
 * The file holds more (counts, parameters); the daemon owns those.
 */
export interface SkillRecipe {
  /** The request with its parameters as `{name}`. */
  template: string
  /** The last few requests it was learned from. */
  requests: string[]
  /** Steps the function replays. */
  steps: number
  /** Time those steps took when the AI did them, ms. */
  baselineMs: number
}

/** Parse the part of `recipe.json` the engine needs. */
export function parseSkillRecipe(raw: unknown): { recipe?: SkillRecipe; problems: string[] } {
  if (!isObject(raw)) return { problems: ['recipe.json: expected an object'] }
  const template = str(raw.template)
  if (!template) return { problems: ['recipe.json: needs a "template"'] }
  const requests = Array.isArray(raw.requests)
    ? raw.requests.filter((r): r is string => typeof r === 'string')
    : []
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    recipe: { template, requests, steps: num(raw.steps), baselineMs: num(raw.baselineMs) },
    problems: [],
  }
}

/**
 * How alike two requests read, 0..1: the share of character pairs they have in common (Dice), spaces and case
 * ignored. Works for Korean without splitting words (v1 recipes, ADR 0044, offered at 0.34).
 */
export function requestLikeness(a: string, b: string): number {
  const pairs = (s: string): Map<string, number> => {
    const t = [...s.toLowerCase().replace(/\s+/g, '')]
    const m = new Map<string, number>()
    for (let i = 0; i + 1 < t.length; i++) {
      const k = `${t[i]}${t[i + 1]}`
      m.set(k, (m.get(k) ?? 0) + 1)
    }
    return m
  }
  const pa = pairs(a)
  const pb = pairs(b)
  let total = 0
  let common = 0
  for (const n of pa.values()) total += n
  for (const [k, n] of pb) {
    total += n
    common += Math.min(n, pa.get(k) ?? 0)
  }
  return total === 0 ? 0 : (2 * common) / total
}

// --- trust ------------------------------------------------------------------------------------------------------

/**
 * Where a skill came from, most trusted first. `builtin` ships inside the app, `official-pack` arrived in a pack
 * signed with the official key, `user-local` is a skill the user (or learn-by-watching) put in their own folder.
 * When two sources carry the same skill id, the more trusted one wins; see `mergeSkillSources` in the loader.
 */
export const SKILL_SOURCES = ['builtin', 'official-pack', 'user-local'] as const
export type SkillSource = (typeof SKILL_SOURCES)[number]

/** Lower is more trusted. */
export function sourceRank(source: SkillSource | undefined): number {
  const i = SKILL_SOURCES.indexOf(source ?? 'user-local')
  return i === -1 ? SKILL_SOURCES.length : i
}

// --- helpers ----------------------------------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t.length > 0 ? t : undefined
}

function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const item of v) {
    const s = str(item)
    if (!s) return undefined
    out.push(s)
  }
  return out
}

function isRegex(source: string): boolean {
  try {
    new RegExp(source)
    return true
  } catch {
    return false
  }
}
