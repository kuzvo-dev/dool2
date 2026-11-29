// The daemon's skill library (ADR 0048, ADR 0058). Three roots, merged most-trusted first:
//   - builtin:       the site skills the app ships with (@dool2/skills `skills/`).
//   - official-pack: the newest signed pack taken from the release feed (pack-update.ts), under <dataDir>/skills/pack.
//   - user-local:    skills the person approved from learn-by-watching drafts (<dataDir>/skills/local), plus a pack
//                    verified with a configured key that is not the official one (<dataDir>/skills/pack-local).
// The recipes kept from requests that got done (<dataDir>/recipes, ADR 0055) are read by their own RecipeBook, which
// counts their hits, and the daemon adds them to each turn's skills.
// A lower-trust root can add sites but never replace a skill a more trusted one carries (mergeSkillSources). The
// engine reads `skills()` at the start of every turn, so `reload()` after a pack install or a draft approval applies
// from the next turn without a restart.

import { join } from 'node:path'
import type { EngineSkill } from '@dool2/engine'
import { SkillLibrary, type SkillRoot } from '@dool2/skill-sdk/loader'
import { builtinSkillsDir } from '@dool2/skills'

/** Where the daemon keeps the skills it did not ship with. */
export interface SkillDirs {
  /** The built-in skills (read-only, inside the app). */
  builtin: string
  /** The installed official pack. */
  pack: string
  /** A pack verified with a configured (non-official) key; trusted like a local skill. */
  packLocal: string
  /** Skills the person approved from their own drafts. */
  local: string
  /** Recipes kept from requests that got done (recipes.ts reads them; not a library root). */
  recipes: string
}

/** The skill folders under a data dir. */
export function skillDirs(dataDir: string, builtin: string = builtinSkillsDir()): SkillDirs {
  const root = join(dataDir, 'skills')
  return {
    builtin,
    pack: join(root, 'pack'),
    packLocal: join(root, 'pack-local'),
    local: join(root, 'local'),
    recipes: join(dataDir, 'recipes'),
  }
}

/** The library roots for {@link skillDirs}, most trusted first. */
export function skillRoots(dirs: SkillDirs): SkillRoot[] {
  return [
    { dir: dirs.builtin, source: 'builtin' },
    { dir: dirs.pack, source: 'official-pack' },
    { dir: dirs.packLocal, source: 'user-local' },
    { dir: dirs.local, source: 'user-local' },
  ]
}

/** Open the library over the data dir's skill folders. Missing folders are simply empty. */
export function openSkillLibrary(dirs: SkillDirs): SkillLibrary {
  return new SkillLibrary(skillRoots(dirs))
}

/** What the daemon reads skills from: a fixed list (tests), or a live library it re-reads every turn. */
export type SkillProvider = readonly EngineSkill[] | { skills(): readonly EngineSkill[] }

/** The skills to resolve against for one turn. */
export function currentSkills(provider: SkillProvider | undefined): EngineSkill[] {
  if (!provider) return []
  if (Array.isArray(provider)) return [...provider]
  return [...(provider as { skills(): readonly EngineSkill[] }).skills()]
}
