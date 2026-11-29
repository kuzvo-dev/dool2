// The ActionEnvelope: a canonical, stable description of the one action to be approved. The phone's secure chip
// signs the envelope's hash, not a loose free-text label, so a signature is bound to the exact recipient, amount and
// merchant (ADR 0043, 0047). Two rules make that binding sound:
//   1. canonicalize() is deterministic — the same action produces the same string regardless of key order, so the
//      phone and the daemon compute the same hash from the same facts.
//   2. envelopeHash() is a sha256 over that string — changing any field (amount, merchant, tier, ...) changes the
//      hash, so a signature made for one action cannot validate for another.

import { createHash, randomUUID } from 'node:crypto'
import type { ActionTier } from '@dool2/core'

/**
 * The canonical description of one action awaiting (or carrying) a phone approval. Everything the signature binds to
 * lives here; nothing else is signed. `nonce` makes each envelope single-use (replay defence) and `createdAt` drives
 * expiry. Secrets never appear here — only the public facts of the action (who, how much, which merchant).
 */
export interface ActionEnvelope {
  /** What the action does, from @dool2/core's gate vocabulary (pay/contact/delete are the ones that reach here). */
  tier: ActionTier
  /** Human label for the approval card and the activity log, e.g. the button text or "Send 50,000 won". */
  label: string
  /** Won spent, for `pay` actions. */
  amountKrw?: number
  /** The merchant/payee the money goes to, for `pay`. */
  merchant?: string
  /** The recipient of a `contact` action (the person messaged, invited, posted to). */
  recipient?: string
  /** The site the action happens on, when it helps bind the action (origin/host). */
  site?: string
  /** The origin of the tab the action runs in (scheme://host[:port]). */
  origin?: string
  /**
   * A fingerprint of exactly what the action presses: for a page element its role, accessible name, form action and
   * ref; for a fetch its method, url and the sha256 of its body. A page that swaps the button or the request after the
   * approval changes this, and the daemon refuses to run.
   */
  target?: string
  /** Where the amount/recipient/merchant came from: read off the page, typed by the person, the vault, contacts. */
  provenance?: Provenance
  /**
   * Where the recipient came from: `page` when the page alone named it (not the person's words, contacts or vault).
   * The card shows a warning line then (ADR 0060).
   */
  recipientFrom?: Provenance
  /** sha256 hex over the bound facts (tier, label, amount, merchant, recipient, origin, target, provenance). */
  binding?: string
  /** Unix ms the envelope was issued (real time). */
  issuedAt?: number
  /** Unix ms after which the approval is dead. */
  expiresAt?: number
  /** One-time value: an envelope with this nonce can be approved and consumed exactly once. */
  nonce: string
  /** Unix ms when the envelope was minted. Expiry is measured from here. */
  createdAt: number
}

/** How several recipients are joined in {@link ActionEnvelope.recipient} (`123-456-789012, 010-9876-5432`). */
export const RECIPIENT_SEPARATOR = ', '

/**
 * The recipients an envelope names, one per entry. More than one means the action or the page named several, and a
 * card whose recipients the page alone named says so (ADR 0072).
 */
export function recipientParts(recipient: string | undefined): string[] {
  return (recipient ?? '')
    .split(RECIPIENT_SEPARATOR)
    .map((r) => r.trim())
    .filter(Boolean)
}

/** Where a bound fact (amount, recipient, merchant) came from. */
export type Provenance = 'page' | 'human' | 'vault' | 'contacts'

/** The fields the signature binds to, in a fixed order. `nonce`/`createdAt` are included so a replay is a new action. */
const FIELDS = [
  'amountKrw',
  'binding',
  'createdAt',
  'expiresAt',
  'issuedAt',
  'label',
  'merchant',
  'nonce',
  'origin',
  'provenance',
  'recipient',
  'recipientFrom',
  'site',
  'target',
  'tier',
] as const

/**
 * A deterministic string for an envelope: the defined fields as sorted `[key, value]` pairs, JSON-encoded. Stable
 * under key reordering (we sort), and an omitted field reads the same as an explicit `undefined` (we skip both), so
 * the phone and the daemon always agree on the bytes to hash.
 */
export function canonicalize(envelope: ActionEnvelope): string {
  const pairs: [string, unknown][] = []
  for (const key of FIELDS) {
    const value = (envelope as unknown as Record<string, unknown>)[key]
    if (value !== undefined) pairs.push([key, value])
  }
  return JSON.stringify(pairs)
}

/** sha256 hex of the canonical envelope. This is what the phone's secure chip signs (ADR 0043). */
export function envelopeHash(envelope: ActionEnvelope): string {
  return createHash('sha256').update(canonicalize(envelope), 'utf8').digest('hex')
}

/** A fresh nonce for a new envelope. The daemon mints one per action it asks the phone to sign. */
export function newNonce(): string {
  return randomUUID()
}
