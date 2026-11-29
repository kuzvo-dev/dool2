// Refine a sandbox GatedAction into the inputs the autonomy gate weighs (ADR 0047). The sandbox classifies an acting
// call conservatively (a click is `act`, a write fetch is `contact`); the engine refines it from the LIVE target — the
// element behind the ref, the focused field's form on Enter, the request on a fetch — with the effect words in
// effects.ts (English and Korean). A refinement only raises a tier; the one exception is a write fetch a skill
// declares safe. This module holds that default refinement and the seam that lets the daemon (and tests) inject a
// richer one. The gate decision itself stays in @dool2/core.

import type { ActionContext, ActionTier, GatedAction } from '@dool2/core'
import type { PageNode, PageSnapshot, PcSnapshot, TargetDescription } from '@dool2/sandbox'
import { effectOf, isSubmitKey, maxTier, parseAmountKrw } from './effects.js'

/** What the classifier learned about the target, for the approval envelope and card (never a field value). */
export interface TargetFacts {
  role?: string
  /** The accessible name the target shows (button text, link text), or the form's submit text on Enter. */
  name?: string
  /** The origin the target lives on. */
  origin?: string
  /** Where the target's form posts, when it has one. */
  formAction?: string
}

/** A refined action: the tier the gate should use plus the pay context it needs. */
export interface RefinedAction extends ActionContext {
  tier: ActionTier
  /** What the target really is, when the classifier could tell. */
  target?: TargetFacts
  /** The merchant/payee a pay goes to, when the daemon knows it (bound into the approval envelope). */
  merchant?: string
  /** The recipient of a contact, when known (bound into the approval envelope). */
  recipient?: string
}

/**
 * Whether a skill declares a write request a safe one (it changes nothing that is hard to undo, like saving a draft or
 * a search filter). Skills carry no such declaration yet; this is the typed seam for it. Unset means no write fetch is
 * safe, so every POST/PUT/PATCH/DELETE stays at least `contact`.
 */
export type SafeWritePolicy = (request: { method: string; url: string }) => boolean

/** Context the engine hands the classifier. */
export interface ClassifyContext {
  /** The latest page snapshot taken this turn. */
  snapshot?: PageSnapshot
  /**
   * The live description of the target (the ref's element for a click, the focused element for Enter/Space), read from
   * the page at classification time. Absent when the page bridge cannot describe.
   */
  described?: TargetDescription
  /** The ref last typed into, a fallback for "what has focus" when the page cannot be described live. */
  focusRef?: string
  /** The latest PC-app snapshot taken this turn. */
  pcSnapshot?: PcSnapshot
  /** Safe-write declarations from skills (see {@link SafeWritePolicy}). */
  isSafeWrite?: SafeWritePolicy
}

/** Turn a sandbox GatedAction into a gate-ready RefinedAction, using whatever page context the engine has. */
export type ActionClassifier = (action: GatedAction, ctx: ClassifyContext) => RefinedAction

/** The ref an acting page call targets, parsed from the GatedAction label (e.g. "click e2" -> "e2"). */
function refOf(label: string): string | undefined {
  const parts = label.trim().split(/\s+/)
  return parts.length > 1 ? parts[parts.length - 1] : undefined
}

function nodeOf(snapshot: PageSnapshot | undefined, ref: string | undefined): PageNode | undefined {
  return ref ? snapshot?.nodes.find((n) => n.ref === ref) : undefined
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

/** A button-ish element whose activation submits its form. */
function submitsForm(d: TargetDescription): boolean {
  if (!d.form) return false
  if (d.tag === 'button') return d.type === '' || d.type === undefined || d.type === 'submit'
  return d.tag === 'input' && (d.type === 'submit' || d.type === 'image')
}

function facts(f: TargetFacts): TargetFacts | undefined {
  const out: TargetFacts = {}
  for (const k of ['role', 'name', 'origin', 'formAction'] as const) if (f[k]) out[k] = f[k]
  return Object.keys(out).length > 0 ? out : undefined
}

interface Reading {
  tier: ActionTier
  /** The target's own label, the only text an amount is read from. */
  amountLabel?: string
  target?: TargetFacts
}

function readClick(action: GatedAction, ref: string, ctx: ClassifyContext): Reading {
  const node = nodeOf(ctx.snapshot, ref)
  const d = ctx.described?.found === true ? ctx.described : undefined
  const name = d?.name || node?.name
  const submit = d && submitsForm(d) ? d.form : undefined
  const effect = effectOf(
    d?.name,
    node?.name,
    // An unnamed icon button reads by the text around it.
    name ? undefined : d?.near,
    submit?.submit,
    submit?.action,
  )
  const target = facts({
    ...(d?.role || node?.role ? { role: d?.role || node?.role } : {}),
    ...(name ? { name } : {}),
    ...((d?.origin ?? originOf(ctx.snapshot?.url))
      ? { origin: d?.origin ?? originOf(ctx.snapshot?.url) }
      : {}),
    ...(submit?.action ? { formAction: submit.action } : {}),
  })
  return {
    tier: maxTier(action.tier, effect),
    ...(name ? { amountLabel: name } : {}),
    ...(target ? { target } : {}),
  }
}

function readSubmitKey(action: GatedAction, ctx: ClassifyContext): Reading {
  const d = ctx.described?.found === true ? ctx.described : undefined
  const focused = nodeOf(ctx.snapshot, ctx.focusRef)
  // Enter on a field submits its form: classify by the form's submit button and action. A field with no form (a chat
  // box) sends by its own handler, so the field's name and the text around it are what say what Enter does.
  const effect = effectOf(
    d?.name,
    d?.form?.submit,
    d?.form?.action,
    d?.form ? undefined : d?.near,
    focused?.name,
  )
  const label = d?.form?.submit || d?.name || focused?.name
  const target = facts({
    ...(d?.role || focused?.role ? { role: d?.role || focused?.role } : {}),
    ...(label ? { name: label } : {}),
    ...((d?.origin ?? originOf(ctx.snapshot?.url))
      ? { origin: d?.origin ?? originOf(ctx.snapshot?.url) }
      : {}),
    ...(d?.form?.action ? { formAction: d.form.action } : {}),
  })
  return {
    tier: maxTier(action.tier, effect),
    ...(label ? { amountLabel: label } : {}),
    ...(target ? { target } : {}),
  }
}

function read(action: GatedAction, ctx: ClassifyContext): Reading {
  const t = action.target
  switch (t?.kind) {
    case 'page-fetch': {
      // A write fetch starts at contact/delete (sandbox). A skill-declared safe write drops to a plain act; effect words
      // in the request (a pay or delete endpoint) raise it.
      const safe = ctx.isSafeWrite?.({ method: t.method, url: t.url }) === true
      const origin = originOf(t.url) ?? originOf(ctx.snapshot?.url)
      return {
        tier: maxTier(safe ? 'act' : action.tier, effectOf(t.url, t.body)),
        ...(origin ? { target: { origin } } : {}),
      }
    }
    case 'page-ref':
      if (t.method === 'click') return readClick(action, t.ref, ctx)
      return { tier: action.tier }
    case 'page-key':
      if (isSubmitKey(t.key)) return readSubmitKey(action, ctx)
      return { tier: action.tier }
    case 'pc-node': {
      if (t.method !== 'click') return { tier: action.tier }
      const node = ctx.pcSnapshot?.nodes.find((n) => n.nodeId === t.nodeId)
      return {
        tier: maxTier(action.tier, effectOf(node?.name)),
        ...(node?.name ? { amountLabel: node.name, target: { name: node.name, role: node.role } } : {}),
      }
    }
    default: {
      // No structured target (goto, vault fills, older callers): the label and its snapshot node, pay words only, as
      // before. "fill secure keypad" is labelled without pay words on purpose (see @dool2/sandbox BRIDGE_METHODS).
      const name = nodeOf(ctx.snapshot, refOf(action.label))?.name ?? action.label
      return { tier: effectOf(name) === 'pay' ? 'pay' : action.tier, amountLabel: name }
    }
  }
}

/**
 * The default classifier. It raises the sandbox's tier by what the live target says (see {@link read}) and, for a pay,
 * attaches the amount the target's own label states. An unknown amount stays unknown (the gate then asks for a
 * signature). It never guesses merchant history or the spending cap (those are the daemon's to supply); a daemon
 * classifier injected via {@link ActionClassifier} fills `merchantKnown`/`underCap`.
 */
export const defaultClassify: ActionClassifier = (action, ctx) => {
  const r = read(action, ctx)
  const tier = action.tier === 'pay' ? 'pay' : r.tier
  const refined: RefinedAction = { tier, ...(r.target ? { target: r.target } : {}) }
  if (tier === 'pay') {
    const amountKrw = parseAmountKrw(r.amountLabel) ?? action.amountKrw
    if (amountKrw !== undefined) refined.amountKrw = amountKrw
    if (action.merchantKnown !== undefined) refined.merchantKnown = action.merchantKnown
  }
  return refined
}
