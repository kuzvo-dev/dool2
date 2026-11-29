/**
 * Optional filesystem loader for skills. Kept out of the core (`index.ts`) so
 * the resolver and parser stay free of `node:fs`; import it explicitly from
 * `@dool2/skill-sdk/loader` when you need to scan a directory.
 *
 * Layout: `<dir>/<id>/SKILL.md`, plus optional siblings `functions/*.js`,
 * `data.json`, `risk.json` and `block.json` (see `extras.ts`). Each
 * subdirectory that holds a `SKILL.md` becomes one skill whose `id` is the
 * subdirectory name.
 *
 * A broken sibling file never drops the skill: the bad part is left out and a
 * readable problem goes into `issues`. A broken `SKILL.md` still throws, as
 * before, so a skill that can never match fails loudly.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Script } from 'node:vm'
import {
  parseSkillBlock,
  parseSkillData,
  parseSkillFunction,
  parseSkillRecipe,
  parseSkillRisk,
  type SkillBlock,
  type SkillData,
  type SkillFunction,
  type SkillRecipe,
  type SkillRisk,
  type SkillSource,
  sourceRank,
} from './extras.js'
import { parseSkillMarkdown } from './frontmatter.js'
import type { SkillMeta } from './resolve.js'

/** A loaded skill: its id, parsed frontmatter, body, source path, and the optional sibling files. */
export interface LoadedSkill {
  meta: SkillMeta
  body: string
  path: string
  /** Named functions from `functions/*.js`, sorted by name. */
  functions?: SkillFunction[]
  /** Data paths from `data.json`. */
  data?: SkillData
  /** Risk points from `risk.json` (they can only raise an action's tier). */
  risk?: SkillRisk
  /** Blocking notes from `block.json`. */
  block?: SkillBlock
  /** A recipe's metadata from `recipe.json` (ADR 0055). */
  recipe?: SkillRecipe
  /** Problems found in the sibling files; the broken parts were left out. */
  issues?: string[]
}

/** Options for {@link loadSkillsFromDir}. */
export interface LoadOptions {
  /** Where these skills came from. Recorded on each `meta.source`. Default `user-local`. */
  source?: SkillSource
}

/** Turn a parsed frontmatter plus an id into the resolver's {@link SkillMeta}. */
export function toSkillMeta(
  id: string,
  frontmatter: ReturnType<typeof parseSkillMarkdown>['frontmatter'],
): SkillMeta {
  const meta: SkillMeta = { id, name: frontmatter.name }
  if (frontmatter.site) meta.site = frontmatter.site
  if (frontmatter.autoInject) meta.autoInject = frontmatter.autoInject
  if (frontmatter.regions) meta.regions = frontmatter.regions
  if (frontmatter.disabled !== undefined) meta.disabled = frontmatter.disabled
  if (frontmatter.login) meta.login = frontmatter.login
  if (frontmatter.status) meta.status = frontmatter.status
  return meta
}

/**
 * Scan `dir` for `<id>/SKILL.md` files and return the parsed skills, sorted by
 * id. A subdirectory without a readable `SKILL.md` is skipped. Returns an empty
 * array when `dir` does not exist.
 */
export function loadSkillsFromDir(dir: string, options: LoadOptions = {}): LoadedSkill[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const skills: LoadedSkill[] = []
  for (const id of entries) {
    const skillDir = join(dir, id)
    if (!isDir(skillDir)) continue

    const skillPath = join(skillDir, 'SKILL.md')
    let markdown: string
    try {
      markdown = readFileSync(skillPath, 'utf8')
    } catch {
      continue
    }

    const { frontmatter, body } = parseSkillMarkdown(markdown)
    const meta = toSkillMeta(id, frontmatter)
    if (options.source) meta.source = options.source
    const skill: LoadedSkill = { meta, body, path: skillPath }
    const issues = loadExtras(skillDir, skill)
    if (issues.length > 0) skill.issues = issues
    skills.push(skill)
  }

  skills.sort((a, b) => a.meta.id.localeCompare(b.meta.id))
  return skills
}

/** Read the optional sibling files into `skill`, returning the problems found. */
function loadExtras(skillDir: string, skill: LoadedSkill): string[] {
  const issues: string[] = []

  const fnDir = join(skillDir, 'functions')
  if (isDir(fnDir)) {
    const fns: SkillFunction[] = []
    for (const file of readdirSync(fnDir).sort()) {
      if (!file.endsWith('.js')) continue
      const source = readFileSync(join(fnDir, file), 'utf8')
      const { fn, problems } = parseSkillFunction(file, source)
      issues.push(...problems)
      if (!fn) continue
      // Compile only (never run) to catch a syntax error at load time instead of mid-turn.
      try {
        new Script(`(async () => {\n${fn.source}\n})`, { filename: `${skill.meta.id}/functions/${file}` })
      } catch (err) {
        issues.push(`functions/${file}: ${(err as Error).message}`)
        continue
      }
      fns.push(fn)
    }
    if (fns.length > 0) skill.functions = fns
  }

  const data = readJson(skillDir, 'data.json', issues)
  if (data !== undefined) {
    const r = parseSkillData(data)
    issues.push(...r.problems)
    if (r.data && r.data.paths.length > 0) skill.data = r.data
  }
  const risk = readJson(skillDir, 'risk.json', issues)
  if (risk !== undefined) {
    const r = parseSkillRisk(risk)
    issues.push(...r.problems)
    if (r.risk && r.risk.points.length > 0) skill.risk = r.risk
  }
  const block = readJson(skillDir, 'block.json', issues)
  if (block !== undefined) {
    const r = parseSkillBlock(block)
    issues.push(...r.problems)
    if (r.block && Object.keys(r.block).length > 0) skill.block = r.block
  }
  const recipe = readJson(skillDir, 'recipe.json', issues)
  if (recipe !== undefined) {
    const r = parseSkillRecipe(recipe)
    issues.push(...r.problems)
    if (r.recipe) skill.recipe = r.recipe
  }
  return issues
}

function readJson(dir: string, file: string, issues: string[]): unknown {
  let text: string
  try {
    text = readFileSync(join(dir, file), 'utf8')
  } catch {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch (err) {
    issues.push(`${file}: not valid JSON (${(err as Error).message})`)
    return undefined
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Merge skills loaded from several sources into one library. When two sources carry the same id, the more trusted
 * source wins (builtin > official-pack > user-local): a downloaded or local skill can add new sites, but it can
 * never replace a skill the app ships with. Sorted by id.
 */
export function mergeSkillSources(lists: readonly (readonly LoadedSkill[])[]): LoadedSkill[] {
  const byId = new Map<string, LoadedSkill>()
  for (const list of lists) {
    for (const skill of list) {
      const prev = byId.get(skill.meta.id)
      if (!prev || sourceRank(skill.meta.source) < sourceRank(prev.meta.source))
        byId.set(skill.meta.id, skill)
    }
  }
  return [...byId.values()].sort((a, b) => a.meta.id.localeCompare(b.meta.id))
}

/** One directory of skills and the trust level of what it holds. */
export interface SkillRoot {
  dir: string
  source: SkillSource
}

/**
 * A skill library over several roots (built-in dir, installed-packs dir, user dir). `skills()` returns the merged
 * set; `reload()` rescans every root, so the daemon can call it after installing a pack and the new skills apply
 * from the next turn without restarting the app. A root whose scan throws (a broken SKILL.md in a pack) keeps its
 * previous skills and reports the error in `errors()`.
 */
export class SkillLibrary {
  readonly #roots: SkillRoot[]
  #byRoot = new Map<string, LoadedSkill[]>()
  #merged: LoadedSkill[] = []
  #errors: string[] = []
  #version = 0

  constructor(roots: readonly SkillRoot[]) {
    this.#roots = [...roots]
    this.reload()
  }

  /** The merged skills, most trusted copy per id. */
  skills(): readonly LoadedSkill[] {
    return this.#merged
  }

  /** Problems from the last reload (whole-root failures and per-skill issues). */
  errors(): readonly string[] {
    return this.#errors
  }

  /** Bumps on every reload; cheap way for callers to notice a change. */
  get version(): number {
    return this.#version
  }

  /** Rescan every root and rebuild the merged set. Returns the number of skills now loaded. */
  reload(): number {
    const errors: string[] = []
    for (const root of this.#roots) {
      try {
        this.#byRoot.set(root.dir, loadSkillsFromDir(root.dir, { source: root.source }))
      } catch (err) {
        errors.push(`${root.dir}: ${(err as Error).message}`)
      }
    }
    this.#merged = mergeSkillSources(this.#roots.map((r) => this.#byRoot.get(r.dir) ?? []))
    for (const s of this.#merged) for (const issue of s.issues ?? []) errors.push(`${s.meta.id}: ${issue}`)
    this.#errors = errors
    this.#version++
    return this.#merged.length
  }
}
