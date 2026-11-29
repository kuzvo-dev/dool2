// Skill functions and skill risk points in a turn (packages/skill-sdk, "Skill shape"). Two small seams:
//   - skillPrelude: the script that exposes the RESOLVED skills' functions as `skills.<id>.<name>(args)` in the
//     turn's sandbox. The functions call the same gated `page` bridge, so nothing they do bypasses the gate.
//   - withSkillRisk: wraps the action classifier so a matched skill's risk.json can RAISE an action's tier (an act on
//     a site's checkout button becomes pay). It never lowers what the base classifier decided.
// Both are pure; the engine passes them into the tool runtime.

import type { ActionTier } from '@dool2/core'
import { buildSkillsPrelude, raiseTier, type SkillRisk, skillCallSyntax } from '@dool2/skill-sdk'
import type { ActionClassifier } from './classify.js'
import type { EngineSkill } from './prompt.js'

/** The prelude for the skills matched this turn, or undefined when none has functions. */
export function skillPrelude(matched: readonly EngineSkill[]): string | undefined {
  return buildSkillsPrelude(
    matched.map((s) => ({ id: s.meta.id, ...(s.functions ? { functions: s.functions } : {}) })),
  )
}

/** The prompt lines that tell the brain which skill functions, data paths and block notes a matched skill has. */
export function skillExtrasSection(skill: EngineSkill): string {
  const lines: string[] = []
  if (skill.functions && skill.functions.length > 0) {
    lines.push('Functions (call inside the code tool; they use the same page and pass the same gate):')
    for (const f of skill.functions) {
      const draft = f.recipe
        ? ' [recipe: the earlier steps run whole; where the page differs it stops and says what changed]'
        : f.draft
          ? ' [draft: untested, check the result]'
          : ''
      lines.push(
        `- \`${skillCallSyntax(skill.meta.id, f.name)}\`${f.description ? ` — ${f.description}` : ''}${draft}`,
      )
    }
  }
  if (skill.data && skill.data.paths.length > 0) {
    lines.push('Data paths (GET with page.fetch, the user session applies):')
    for (const p of skill.data.paths) {
      const extra = [
        p.pick ? `pick ${p.pick}` : '',
        p.embedded ? `embedded ${p.embedded}` : '',
        p.notes ?? '',
      ]
        .filter(Boolean)
        .join('; ')
      lines.push(`- ${p.name}: ${p.url}${extra ? ` (${extra})` : ''}`)
    }
  }
  const b = skill.block
  if (b) {
    const parts: string[] = []
    if (b.engine && b.engine !== 'any')
      parts.push(`works best in ${b.engine === 'chrome' ? "the user's Chrome" : "Dool2's own browser"}`)
    if (b.minIntervalSec) parts.push(`leave ${b.minIntervalSec}s between lookups`)
    if (b.loginLifetimeMin) parts.push(`login lasts about ${b.loginLifetimeMin} min`)
    if (parts.length > 0) lines.push(`Site pacing: ${parts.join('; ')}.`)
    for (const x of b.blocks ?? []) lines.push(`- Block screen /${x.text}/${x.note ? `: ${x.note}` : ''}`)
    if (b.loginMarkers?.length) lines.push(`- Login screen shows /${b.loginMarkers.join('|')}/`)
  }
  return lines.join('\n')
}

/** Parse the URL out of a `goto <url>` label. */
function gotoTarget(label: string): string | undefined {
  const m = /^goto\s+(\S+)/.exec(label)
  return m?.[1]
}

/** The ref an acting call targets, parsed from its label (`click e2` -> `e2`). */
function refOf(label: string): string | undefined {
  const parts = label.trim().split(/\s+/)
  return parts.length > 1 ? parts[parts.length - 1] : undefined
}

/**
 * Wrap a classifier with the risk points of the matched skills. The base runs first; then the acted node's name, the
 * page URL and the call target are matched against every point, and the tier becomes the highest of the two.
 */
export function withSkillRisk(base: ActionClassifier, risks: readonly SkillRisk[]): ActionClassifier {
  if (risks.length === 0) return base
  return (action, ctx) => {
    const refined = base(action, ctx)
    const ref = refOf(action.label)
    const node = ref ? ctx.snapshot?.nodes.find((n) => n.ref === ref) : undefined
    const target = gotoTarget(action.label)
    const raised = raiseTier(
      {
        tier: refined.tier,
        ...(node?.name !== undefined ? { name: node.name } : {}),
        ...(ctx.snapshot?.url !== undefined ? { pageUrl: ctx.snapshot.url } : {}),
        ...(target !== undefined ? { targetUrl: target } : {}),
      },
      risks,
    )
    return raised.tier === refined.tier ? refined : { ...refined, tier: raised.tier as ActionTier }
  }
}
