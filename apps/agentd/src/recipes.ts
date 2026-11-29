// Recipes, wired into the daemon (ADR 0055). After a turn whose finish check passed, the code snippets that did the
// work are captured (@dool2/skill-learn captureRecipe) and written as a user-local skill folder:
//
//   <dir>/<recipe id>/SKILL.md            matched by the site and the request's words (status: draft)
//   <dir>/<recipe id>/functions/replay.js the steps, runnable whole in the sandbox as skills[id].replay(args)
//   <dir>/<recipe id>/recipe.json         the metadata: template, parameters, baseline time, offered/hit/miss counts
//   <dir>/<recipe id>/risk.json           raise-only risk points for steps the gate weighed above `act`
//
// The folder is on this PC only, like the work log. A recipe for the same site + intent is refreshed in place.

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EngineSkill, RecipeEvent, TurnResult } from '@dool2/engine'
import { type CapturedRecipe, captureRecipe, type RecipeMeta } from '@dool2/skill-learn'
import { type LoadedSkill, loadSkillsFromDir } from '@dool2/skill-sdk/loader'

/** Most recipes kept; the least recently updated go first. */
export const MAX_RECIPES = 60
/** A recipe whose replay stopped this many times, and more often than it got through, is forgotten (ADR 0044). */
export const FORGET_AFTER_MISSES = 3

export interface RecipeBookOptions {
  /** The folder recipes are written to (a user-local skills root). */
  dir: string
  now?: () => number
  /** Most recipes kept. Default {@link MAX_RECIPES}. */
  max?: number
}

/** The outcome of one capture, for the `recipe` event. */
export interface RecipeSaved {
  id: string
  /** True when it refreshed a recipe already kept for the same site + intent. */
  updated: boolean
  steps: number
  params: string[]
}

/** The user-local recipe folder: capture after a turn, read the metadata. */
export class RecipeBook {
  readonly dir: string
  readonly #now: () => number
  readonly #max: number
  /** The loaded recipe skills, until something is written. */
  #cache: LoadedSkill[] | undefined

  constructor(opts: RecipeBookOptions) {
    this.dir = opts.dir
    this.#now = opts.now ?? Date.now
    this.#max = opts.max ?? MAX_RECIPES
  }

  /** The metadata of a kept recipe, or undefined. */
  meta(id: string): RecipeMeta | undefined {
    try {
      return JSON.parse(readFileSync(join(this.dir, id, 'recipe.json'), 'utf8')) as RecipeMeta
    } catch {
      return undefined
    }
  }

  /** The kept recipes as skills for the engine (offered only on a request that reads like theirs). */
  skills(): EngineSkill[] {
    this.#cache ??= loadSkillsFromDir(this.dir, { source: 'user-local' }).filter(
      (s) => s.recipe !== undefined,
    )
    return this.#cache
  }

  /**
   * Count a turn's recipe events on each recipe (offered, hits, misses, time saved). Returns the ids forgotten
   * because their replays kept stopping.
   */
  record(events: readonly RecipeEvent[]): string[] {
    const forgot: string[] = []
    const byId = new Map<string, RecipeEvent[]>()
    for (const e of events) byId.set(e.id, [...(byId.get(e.id) ?? []), e])
    for (const [id, list] of byId) {
      const meta = this.meta(id)
      if (!meta) continue
      for (const e of list) {
        if (e.event === 'offered') meta.offered++
        if (e.event === 'hit') {
          meta.hits++
          meta.savedMs += e.savedMs ?? 0
        }
        // A step the gate held for the person is not the recipe failing.
        if (e.event === 'miss' && e.reason !== 'gate') meta.misses++
      }
      try {
        if (meta.misses >= FORGET_AFTER_MISSES && meta.misses > meta.hits) {
          rmSync(join(this.dir, id), { recursive: true, force: true })
          forgot.push(id)
        } else {
          writeFileSync(join(this.dir, id, 'recipe.json'), `${JSON.stringify(meta, null, 2)}\n`)
        }
      } catch {
        // Counting is best effort.
      }
      this.#cache = undefined
    }
    return forgot
  }

  /** Every kept recipe's metadata. */
  list(): RecipeMeta[] {
    let ids: string[]
    try {
      ids = readdirSync(this.dir)
    } catch {
      return []
    }
    return ids.flatMap((id) => {
      const m = this.meta(id)
      return m ? [m] : []
    })
  }

  /**
   * Capture the turn's steps when it got the request done. Returns what was saved, or undefined when the turn is not
   * one to keep (see captureRecipe). Never throws: a recipe that cannot be written is simply not kept.
   */
  capture(request: string, url: string | undefined, result: TurnResult): RecipeSaved | undefined {
    if (result.stop !== 'done') return undefined
    const finish = lastFinish(result)
    const turn = {
      request,
      ...(url !== undefined ? { url } : {}),
      ...(finish !== undefined ? { finish } : {}),
      runs: result.codeRuns,
      pendingApprovals: result.approvals.length,
      now: this.#now(),
    }
    const probe = captureRecipe(turn)
    if (!probe) return undefined
    const previous = this.meta(probe.id)
    const recipe = previous ? (captureRecipe(turn, previous) as CapturedRecipe) : probe
    try {
      this.#write(recipe)
      this.#prune()
    } catch {
      return undefined
    } finally {
      this.#cache = undefined
    }
    return {
      id: recipe.id,
      updated: previous !== undefined,
      steps: recipe.meta.steps,
      params: recipe.meta.params.map((p) => p.name),
    }
  }

  #write(recipe: CapturedRecipe): void {
    const root = join(this.dir, recipe.id)
    // A refreshed recipe replaces its files whole (a step may have gone, and with it risk.json).
    rmSync(root, { recursive: true, force: true })
    for (const [rel, text] of Object.entries(recipe.files)) {
      const path = join(root, rel)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
  }

  #prune(): void {
    const all = this.list()
    if (all.length <= this.#max) return
    const old = all.sort((a, b) => a.updatedAt - b.updatedAt).slice(0, all.length - this.#max)
    for (const m of old) {
      const root = join(this.dir, m.id)
      if (isDir(root)) rmSync(root, { recursive: true, force: true })
    }
  }
}

/** The outcome of the turn's last finish check, if one ran. */
function lastFinish(result: TurnResult): 'pass' | 'continue' | 'skip' | 'stuck' | undefined {
  for (let i = result.transcript.length - 1; i >= 0; i--) {
    const item = result.transcript[i]
    if (item?.kind === 'finish_check') return item.outcome
  }
  return undefined
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
