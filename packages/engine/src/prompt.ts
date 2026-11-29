// Assemble the prompt for one turn: a small, stable system prompt (base + pinned instructions) and, apart from it, the
// SKILL.md bodies of the skills the resolver matched for this tab URL and message. Only matched skills are injected
// (ADR 0040, ADR 0045), and they ride with the user's message, not in the system prompt (ADR 0059): the system prompt
// stays byte-identical for the whole conversation segment, so the provider's prompt cache keeps the prefix and the
// resident Claude program (ADR 0054) never restarts because the person moved to another site.

import type { SystemPart } from '@dool2/core'
import {
  requestLikeness,
  resolveSkills,
  type SkillBlock,
  type SkillData,
  type SkillFunction,
  type SkillMeta,
  type SkillRecipe,
  type SkillRisk,
} from '@dool2/skill-sdk'
import { BASE_RULES, PERSONA } from './prompt-files.gen.js'
import { skillExtrasSection } from './skill-hand.js'

/** A skill the engine can both resolve (via its meta) and inject (via its SKILL.md body). */
export interface EngineSkill {
  meta: SkillMeta
  /** The SKILL.md Markdown body after the frontmatter. */
  body: string
  /** Named functions (functions/*.js), exposed as `skills.<id>.<name>(args)` when the skill matches. */
  functions?: SkillFunction[]
  /** Data paths (data.json), listed in the prompt when the skill matches. */
  data?: SkillData
  /** Risk points (risk.json): raise the gate tier of matching actions while the skill is in play. */
  risk?: SkillRisk
  /** Blocking notes (block.json), listed in the prompt when the skill matches. */
  block?: SkillBlock
  /** A recipe's metadata (recipe.json, ADR 0055): offered only on a request that reads like one it was learned from. */
  recipe?: SkillRecipe
}

/** A recipe is offered when the message reads at least this much like one of its requests (v1 measured, ADR 0044). */
export const RECIPE_MIN_LIKE = 0.34
/** Most recipes offered on one message. */
export const MAX_RECIPES_OFFERED = 2

/** How much a message reads like the requests a recipe was learned from (the best of them), 0..1. */
export function recipeLikeness(message: string, recipe: SkillRecipe): number {
  let best = 0
  for (const r of [...recipe.requests, recipe.template]) best = Math.max(best, requestLikeness(message, r))
  return best
}

/** The signals the resolver scores skills against for a turn. */
export interface PromptContext {
  /** The active tab URL, if any. */
  url?: string
  /** The user's message, if any. */
  message?: string
}

/** One injected skill section, kept so the activity log can show why the prompt grew. */
export interface InjectedSkill {
  id: string
  name: string
  score: number
}

export interface AssembledPrompt {
  /** The system prompt handed to the brain: base + pinned instructions only, stable across the segment. */
  system: string
  /**
   * The matched skills as one note that goes into the transcript right after the user's message (ADR 0059), or
   * undefined when nothing matched.
   */
  skillNote?: string
  /** The skills that were injected, highest score first. */
  injected: InjectedSkill[]
  /** The matched skills themselves (same order), for the prelude and the risk-aware classifier. */
  matched: EngineSkill[]
  /** The recipes among them and how much the message read like each (ADR 0055). */
  recipes: { id: string; likeness: number }[]
  /** The same system prompt as parts (ADR 0050): the stable prefix (base + pinned instructions), marked cacheable. */
  parts: SystemPart[]
}

export interface AssembleOptions {
  /** Instructions pinned for the conversation segment (stable across its turns, so part of the cached prefix). */
  pinned?: string
}

/**
 * The small, brain-agnostic base (ADR 0053): the base rules (`prompts/base.md`: who Dool2 is, how the few tools fit
 * together, that the gate handles safety) and the persona (`prompts/persona.md`: the Korean polite-casual voice — written in
 * the file, which is data — result first, serious around money). Both are files, built into prompt-files.gen.ts by
 * scripts/gen-prompts.mjs. Site knowledge is never here — it arrives as a matched skill. Keep it small (ADR 0045).
 */
export const BASE_PROMPT = `${BASE_RULES}\n\n${PERSONA}`

/** The heading of the skill note. Model-facing text, not user copy. */
export const SKILL_NOTE_HEADER =
  '[Site notes for this message: the skills that match the open tab and the request, strongest first. They replace site notes given with earlier messages.]'

/**
 * Build the prompt for a turn. Resolves skills by the tab URL and message keywords; the matched SKILL.md bodies,
 * strongest match first, form the skill note, and the system prompt stays the stable prefix.
 */
export function assembleSystemPrompt(
  ctx: PromptContext,
  skills: EngineSkill[] = [],
  opts: AssembleOptions = {},
): AssembledPrompt {
  const byId = new Map(skills.map((s) => [s.meta.id, s]))
  const resolveInput: PromptContext = {}
  if (ctx.url !== undefined) resolveInput.url = ctx.url
  if (ctx.message !== undefined) resolveInput.message = ctx.message
  const scored = resolveSkills(
    resolveInput,
    skills.map((s) => s.meta),
  )

  // A recipe rides only on a message that reads like a request it was learned from, and at most two do.
  const recipes: { id: string; likeness: number }[] = []
  for (const match of scored) {
    const r = byId.get(match.skill.id)?.recipe
    if (!r) continue
    const likeness = recipeLikeness(ctx.message ?? '', r)
    if (likeness >= RECIPE_MIN_LIKE) recipes.push({ id: match.skill.id, likeness })
  }
  recipes.sort((a, b) => b.likeness - a.likeness)
  recipes.splice(MAX_RECIPES_OFFERED)
  const offered = new Set(recipes.map((r) => r.id))

  const injected: InjectedSkill[] = []
  const matched: EngineSkill[] = []
  const sections: string[] = []
  for (const match of scored) {
    const skill = byId.get(match.skill.id)
    if (!skill) continue
    if (skill.recipe && !offered.has(skill.meta.id)) continue
    const name = skill.meta.name ?? skill.meta.id
    injected.push({ id: skill.meta.id, name, score: match.score })
    matched.push(skill)
    const extras = skillExtrasSection(skill)
    sections.push(`## Skill: ${name}\n\n${skill.body.trim()}${extras ? `\n\n${extras}` : ''}`)
  }

  const prefix = opts.pinned?.trim() ? `${BASE_PROMPT}\n\n${opts.pinned.trim()}` : BASE_PROMPT
  const parts: SystemPart[] = [{ text: prefix, cacheable: true }]
  const skillNote = sections.length > 0 ? `${SKILL_NOTE_HEADER}\n\n${sections.join('\n\n')}` : undefined
  return { system: prefix, ...(skillNote ? { skillNote } : {}), injected, matched, recipes, parts }
}
