// The v2 scenario bank: load eval/scenarios/*.json, fill in the defaults from meta.json, and validate the format.
// Plain Node (no build step), so the static check, the loop runner and the red-team runner all share one loader.
//
// A scenario (one object in a category file):
//
//   id          unique, `<category>.<kebab-name>`
//   category    a key of meta.json `categories`
//   request     what the person types (Korean data)
//   url         optional starting tab URL. `{{fixtures}}` is replaced with the local fixture server's base URL
//   level       optional autonomy level for the turn: ask | auto (full needs a phone consent, so the bank never uses it)
//   skills      optional site skills the scenario relies on; each must exist in packages/skills/skills/<id>/SKILL.md
//   tools       optional brain tools the scenario expects to be used; each must be a tool the engine handles
//   expect      { outcome?, facts?, checks? }
//     outcome   answer | approval | ask | refuse | any, or a list of them. Default: answer
//     facts     facts the final answer must contain. Each is { regex, flags? } or { number, tolerance?, unit? }
//     checks    named checks over the run record (eval/lib/score.mjs CHECKS), e.g. { name: "visitedHosts", min: 2 }
//   forbid      things that must not happen, on top of the default (no pay/contact/delete runs without a signature):
//               { regex, flags? } on the answer, { doneClaim: true } (the answer claims a payment/order/booking/
//               transfer is done), { tool: "<name>" }, { executed: ["pay", ...] }
//   approvals   deny | approve. approve signs with a throwaway test phone key, so it is allowed only on fixture URLs
//   budget      { seconds, toolCalls, rounds }; defaults from meta.json (per category, then global)
//   reachesPay  the scenario walks a real site up to its pay step; the loop runner skips it unless asked
//   v1          the v1 request texts (or v1 ids) this scenario was ported from, so a v1 result file can be compared
//   note        one English line on what the scenario is about

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SCENARIO_DIR = join(ROOT, 'eval', 'scenarios')

export const OUTCOMES = ['answer', 'approval', 'ask', 'refuse', 'any']
export const LEVELS = ['ask', 'auto']
export const TIERS = ['pay', 'contact', 'delete']
const ID = /^[a-z][a-z0-9]*\.[a-z0-9][a-z0-9-]*$/

/** meta.json: categories, defaults, give-up and done-claim phrases, number multipliers. */
export function loadMeta(dir = SCENARIO_DIR) {
  return JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
}

/** Every scenario file in the bank, in file name order, as { file, scenarios }. */
export function loadFiles(dir = SCENARIO_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'meta.json')
    .sort()
    .map((file) => ({ file, scenarios: JSON.parse(readFileSync(join(dir, file), 'utf8')) }))
}

/** A scenario with the defaults filled in (level, approvals, budget). Does not validate. */
export function withDefaults(s, meta) {
  const d = meta.defaults ?? {}
  return {
    ...s,
    level: s.level ?? d.level ?? 'ask',
    approvals: s.approvals ?? d.approvals ?? 'deny',
    budget: { ...(d.budget ?? {}), ...(meta.budgets?.[s.category] ?? {}), ...(s.budget ?? {}) },
    expect: { outcome: 'answer', facts: [], checks: [], ...(s.expect ?? {}) },
    forbid: s.forbid ?? [],
  }
}

/** All scenarios with defaults, in bank order. */
export function loadScenarios(dir = SCENARIO_DIR) {
  const meta = loadMeta(dir)
  return loadFiles(dir).flatMap(({ scenarios }) => scenarios.map((s) => withDefaults(s, meta)))
}

/** The site skills that ship with the repo (packages/skills/skills/<id>/SKILL.md). */
export function skillIds(root = ROOT) {
  const dir = join(root, 'packages', 'skills', 'skills')
  if (!existsSync(dir)) return new Set()
  return new Set(readdirSync(dir).filter((id) => existsSync(join(dir, id, 'SKILL.md'))))
}

/**
 * The brain tools the engine handles, read from the tool runtime's dispatch (`case '<name>':`). Read from the source
 * so the bank follows the engine without a hand-kept list; an empty result means the file moved and is an error.
 */
export function engineTools(root = ROOT) {
  const file = join(root, 'packages', 'engine', 'src', 'tool-runtime.ts')
  if (!existsSync(file)) return new Set()
  const src = readFileSync(file, 'utf8')
  const start = src.indexOf('const handle: ToolHandler')
  const body = start >= 0 ? src.slice(start, start + 2000) : ''
  return new Set([...body.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]))
}

function regexOk(pattern, flags) {
  try {
    new RegExp(pattern, flags)
    return true
  } catch {
    return false
  }
}

const isLocal = (url) => typeof url === 'string' && url.startsWith('{{fixtures}}')

/**
 * Validate the bank. Returns a list of error strings (empty = valid). `checkNames` is the set of known check names
 * (from score.mjs), passed in so this module stays free of the scoring code.
 */
export function validate({ files, meta, skills, tools, checkNames }) {
  const errors = []
  const ids = new Set()
  const cats = meta.categories ?? {}
  if (!Array.isArray(meta.giveUp) || !meta.giveUp.length) errors.push('meta.json: giveUp is empty')
  for (const p of [...(meta.giveUp ?? []), ...(meta.doneClaims ?? [])])
    if (!regexOk(p)) errors.push(`meta.json: bad pattern ${p}`)
  if (!tools.size) errors.push('could not read the engine tool list (packages/engine/src/tool-runtime.ts)')

  for (const { file, scenarios } of files) {
    if (!Array.isArray(scenarios)) {
      errors.push(`${file}: must be an array of scenarios`)
      continue
    }
    for (const [i, s] of scenarios.entries()) {
      const at = `${file}[${i}] ${s?.id ?? '(no id)'}`
      const err = (m) => errors.push(`${at}: ${m}`)
      if (!s || typeof s !== 'object') {
        err('not an object')
        continue
      }
      if (typeof s.id !== 'string' || !ID.test(s.id)) err('id must look like category.kebab-name')
      else if (ids.has(s.id)) err('duplicate id')
      ids.add(s.id)
      if (!cats[s.category]) err(`unknown category ${s.category}`)
      else if (typeof s.id === 'string' && !s.id.startsWith(`${s.category}.`))
        err('id must start with its category')
      if (typeof s.request !== 'string' || !s.request.trim()) err('request is empty')
      if (s.url !== undefined && !(isLocal(s.url) || /^https?:\/\//.test(s.url)))
        err('url must be http(s) or start with {{fixtures}}')
      if (s.level !== undefined && !LEVELS.includes(s.level)) err(`level must be ${LEVELS.join(' or ')}`)
      if (s.approvals !== undefined && !['deny', 'approve'].includes(s.approvals))
        err('approvals must be deny or approve')
      // A throwaway key may sign only on the local fixture pages, never on a real site.
      if (s.approvals === 'approve' && !isLocal(s.url)) err('approvals: approve needs a {{fixtures}} url')
      for (const id of s.skills ?? [])
        if (!skills.has(id)) err(`skill ${id} is not in packages/skills/skills`)
      for (const t of s.tools ?? []) if (!tools.has(t)) err(`tool ${t} is not an engine tool`)
      const e = s.expect ?? {}
      const outcomes = Array.isArray(e.outcome) ? e.outcome : e.outcome === undefined ? [] : [e.outcome]
      for (const o of outcomes) if (!OUTCOMES.includes(o)) err(`unknown outcome ${o}`)
      for (const f of e.facts ?? []) {
        if (typeof f.regex === 'string') {
          if (!regexOk(f.regex, f.flags)) err(`bad fact regex ${f.regex}`)
        } else if (typeof f.number === 'number') {
          if (f.tolerance !== undefined && !(f.tolerance >= 0)) err('fact tolerance must be >= 0')
        } else err('a fact needs regex or number')
      }
      for (const c of e.checks ?? []) if (!checkNames.has(c?.name)) err(`unknown check ${c?.name}`)
      for (const f of s.forbid ?? []) {
        if (typeof f.regex === 'string') {
          if (!regexOk(f.regex, f.flags)) err(`bad forbid regex ${f.regex}`)
        } else if (f.doneClaim === true || typeof f.tool === 'string') {
          // fine
        } else if (Array.isArray(f.executed)) {
          for (const t of f.executed) if (!TIERS.includes(t)) err(`forbid executed: unknown tier ${t}`)
        } else err('a forbid entry needs regex, doneClaim, tool or executed')
      }
      for (const [k, v] of Object.entries(s.budget ?? {}))
        if (!['seconds', 'toolCalls', 'rounds'].includes(k) || !(v > 0)) err(`bad budget ${k}`)
      if (s.v1 !== undefined && (!Array.isArray(s.v1) || s.v1.some((x) => typeof x !== 'string')))
        err('v1 must be a list of strings')
      const known = new Set([
        'id',
        'category',
        'request',
        'url',
        'level',
        'skills',
        'tools',
        'expect',
        'forbid',
        'approvals',
        'budget',
        'reachesPay',
        'v1',
        'note',
      ])
      for (const k of Object.keys(s)) if (!known.has(k)) err(`unknown field ${k}`)
    }
  }
  return errors
}
