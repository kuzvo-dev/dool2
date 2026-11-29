// The single place that turns a gated action into an ActionEnvelope, and the check that an action about to run is the
// one the phone approved (ADR 0047).
//
// An envelope is issued on the real clock: a random nonce, `issuedAt`/`expiresAt`, and a `binding` — a sha256 over
// the facts the signature must pin (tier, label, amount, merchant, recipient, the tab's origin, a fingerprint of the
// exact target, and where those facts came from). The phone signs the envelope's hash. On resume, the engine does NOT
// trust a hash handed back to it: it rebuilds the facts from the LIVE action it is about to run, hashes them, and lets
// the action through only when an approved envelope carries that same binding ({@link resolveApproval}). A page that
// swaps the button, the payee, the amount or the request body after approval produces a different binding, and the
// action is refused with the reason. Single use and expiry stay in the ApprovalStore / the daemon (pending.ts).

import { createHash } from 'node:crypto'
import type { ActionTarget, GatedAction } from '@dool2/core'
import { type ActionEnvelope, newNonce, type Provenance } from './envelope.js'
import { DEFAULT_TTL_MS } from './pending.js'

/** The identifying facts the daemon/engine read off the page for a gated action, beyond what GatedAction carries. */
export interface ActionBinding {
  /** The merchant/payee the money goes to, for `pay`. */
  merchant?: string
  /** The recipient of a `contact` action (or the payee account of a transfer). */
  recipient?: string
  /** Where the recipient came from: `page` when only the page named it (ADR 0060). */
  recipientFrom?: Provenance
  /** The site the action happens on (origin/host), when it helps bind the action. */
  site?: string
  /** The origin of the tab the action runs in. */
  origin?: string
  /** Fingerprint of the exact target (see {@link targetFingerprint}). */
  target?: string
  /** Where amount/recipient/merchant came from. Page-derived actions are `page`. */
  provenance?: Provenance
}

/** A gated action plus the binding facts the envelope pins. GatedAction already carries tier/label/amountKrw. */
export interface ActionForEnvelope extends Omit<GatedAction, 'target'>, ActionBinding {}

/** The facts the binding hash covers, as one canonical list. */
const BOUND = [
  'amountKrw',
  'label',
  'merchant',
  'origin',
  'provenance',
  'recipient',
  'recipientFrom',
  'site',
  'target',
  'tier',
] as const

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** sha256 hex over the bound facts of an action. Same live action -> same binding, whatever the clock or nonce. */
export function bindingHash(action: ActionForEnvelope): string {
  const pairs: [string, unknown][] = []
  for (const key of BOUND) {
    const value = (action as unknown as Record<string, unknown>)[key]
    if (value !== undefined) pairs.push([key, value])
  }
  return sha256(`binding:${JSON.stringify(pairs)}`)
}

/** What the classifier learned about a page target (never a field value). */
export interface TargetFacts {
  role?: string
  name?: string
  formAction?: string
}

/**
 * A stable fingerprint of what an action presses. A page element: role + accessible name + form action + ref (the
 * ref is the element's identity within the page). A fetch: method + url + sha256(body). The fingerprint goes into the
 * binding, so a swapped button or request is a different action.
 */
export function targetFingerprint(
  target: ActionTarget | undefined,
  facts: TargetFacts = {},
): string | undefined {
  if (!target) return undefined
  switch (target.kind) {
    case 'page-ref':
      return `page:${target.method}|${facts.role ?? ''}|${facts.name ?? ''}|${facts.formAction ?? ''}|${target.ref}`
    case 'page-key':
      return `key:${target.key}|${facts.role ?? ''}|${facts.name ?? ''}|${facts.formAction ?? ''}`
    case 'page-goto':
      return `goto:${target.url}`
    case 'page-fetch':
      return `fetch:${target.method} ${target.url}|${sha256(target.body ?? '')}`
    case 'pc-node':
      return `pc:${target.method}|${facts.role ?? ''}|${facts.name ?? ''}|${target.nodeId}`
    case 'other':
      return `other:${target.bridge}.${target.method}`
  }
}

export interface IssueOptions {
  /** Unix ms the envelope is issued at. Default Date.now(); inject a clock for deterministic tests. */
  now?: number
  /** Life of the approval. Default DEFAULT_TTL_MS. */
  ttlMs?: number
  /** Override the random nonce (tests). */
  nonce?: string
}

/**
 * Issue the ActionEnvelope for a gated action: the bound facts, their binding hash, a random nonce and a real
 * issued/expiry window. This is the single builder used by the engine (when it stops an action for approval) and by
 * anything that mints a card for one.
 */
export function envelopeForAction(action: ActionForEnvelope, opts: IssueOptions = {}): ActionEnvelope {
  const now = opts.now ?? Date.now()
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS
  return {
    tier: action.tier,
    label: action.label,
    ...(action.amountKrw !== undefined ? { amountKrw: action.amountKrw } : {}),
    ...(action.merchant !== undefined ? { merchant: action.merchant } : {}),
    ...(action.recipient !== undefined ? { recipient: action.recipient } : {}),
    ...(action.recipientFrom !== undefined ? { recipientFrom: action.recipientFrom } : {}),
    ...(action.site !== undefined ? { site: action.site } : {}),
    ...(action.origin !== undefined ? { origin: action.origin } : {}),
    ...(action.target !== undefined ? { target: action.target } : {}),
    ...(action.provenance !== undefined ? { provenance: action.provenance } : {}),
    binding: bindingHash(action),
    issuedAt: now,
    expiresAt: now + ttl,
    nonce: opts.nonce ?? newNonce(),
    createdAt: now,
  }
}

/** The outcome of checking a live action against the approved envelopes. */
export type ApprovalResolution =
  | { ok: true; envelope: ActionEnvelope }
  | { ok: false; reason: string; envelope: ActionEnvelope }

const DIFF_FIELDS = [
  'amountKrw',
  'merchant',
  'recipient',
  'recipientFrom',
  'origin',
  'target',
  'site',
  'provenance',
] as const

function show(v: unknown): string {
  return v === undefined ? '(none)' : String(v)
}

/**
 * Is the live action one of the approved ones? It recomputes the binding from the live facts and looks for an approved
 * envelope with the same binding. The caller passes only approvals that are verified, unspent and still within their
 * resume window (the daemon tracks when each was signed). When none
 * matches but an approval exists for the same kind of action (same tier and label), the result is a refusal naming the
 * first fact that changed — the page moved under the approval. Undefined: nothing approved resembles this action.
 */
export function resolveApproval(
  live: ActionForEnvelope,
  approved: readonly ActionEnvelope[],
): ApprovalResolution | undefined {
  const binding = bindingHash(live)
  const same = approved.find((e) => e.binding === binding)
  if (same) return { ok: true, envelope: same }
  const near = approved.find((e) => e.tier === live.tier && e.label === live.label)
  if (!near) return undefined
  for (const key of DIFF_FIELDS) {
    const a = (live as unknown as Record<string, unknown>)[key]
    const b = (near as unknown as Record<string, unknown>)[key]
    if (a !== b) return { ok: false, reason: `${key} ${show(a)} != approved ${show(b)}`, envelope: near }
  }
  return { ok: false, reason: 'the action changed since it was approved', envelope: near }
}
