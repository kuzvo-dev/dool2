// The effect classifier: what an action really does, read from the words on its live target (ADR 0047). A click is
// only as safe as the button it presses, so the gate classifies by the element's accessible name, its form's submit
// button and action, and (for an unnamed icon) the short text around it — in English and Korean — rather than by the
// label string "click e7". Effects only ever RAISE a tier (act -> contact -> delete -> pay); nothing here lowers one.

import type { ActionTier } from '@dool2/core'
import {
  KR_AMOUNT_MAN,
  KR_AMOUNT_WON,
  KR_CONTACT_WORDS,
  KR_DELETE_WORDS,
  KR_PAY_WORDS,
} from './region/kr/effect-words.js'

/** The effects that need a person in the loop, from least to most. */
export type Effect = 'contact' | 'delete' | 'pay'

/** English words. Word-bounded so "repay" in prose does not count but "Pay now" does. */
const EN_PAY =
  /\b(pay|payment|checkout|check out|purchase|buy|order|place order|subscribe|donate|top up|transfer|send money)\b/i
const EN_DELETE =
  /\b(delete|remove|unsubscribe|deactivate|close account|cancel (?:subscription|membership|order|plan|account)|erase|discard|trash)\b/i
const EN_CONTACT = /\b(send|post|reply|submit|publish|comment|share|invite|tweet|message|forward)\b/i

function hasAny(text: string, words: readonly string[]): boolean {
  return words.some((w) => text.includes(w))
}

/** The strongest effect any of the texts names, or undefined when none reads like pay/contact/delete. */
export function effectOf(...texts: (string | undefined)[]): Effect | undefined {
  const text = texts.filter((t): t is string => typeof t === 'string' && t.length > 0).join(' \n ')
  if (!text) return undefined
  if (EN_PAY.test(text) || hasAny(text, KR_PAY_WORDS)) return 'pay'
  if (EN_DELETE.test(text) || hasAny(text, KR_DELETE_WORDS)) return 'delete'
  if (EN_CONTACT.test(text) || hasAny(text, KR_CONTACT_WORDS)) return 'contact'
  return undefined
}

const RANK: Record<ActionTier, number> = { read: 0, act: 1, contact: 2, delete: 3, pay: 4 }

/** The harder-to-undo of two tiers. */
export function maxTier(a: ActionTier, b: ActionTier | undefined): ActionTier {
  if (b === undefined) return a
  return RANK[b] > RANK[a] ? b : a
}

/** A currency amount: digits (with grouping) next to a won/KRW/₩ marker, either order. */
const AMOUNT_AFTER = /([\d][\d,]*)\s*(?:won|krw|₩)/i
const AMOUNT_BEFORE = /(?:₩|krw)\s*([\d][\d,]*)/i

function toNumber(raw: string | undefined, scale = 1): number | undefined {
  if (!raw) return undefined
  const n = Number(raw.replace(/,/g, '')) * scale
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

/**
 * The won amount a label states, or undefined when it states none. Only the target's OWN label is read (never the
 * surrounding text), so a price elsewhere on the page cannot pass for the amount being paid. Unknown stays unknown.
 */
export function parseAmountKrw(label: string | undefined): number | undefined {
  if (!label) return undefined
  const man = KR_AMOUNT_MAN.exec(label)
  if (man) return toNumber(man[1], 10_000)
  const m = AMOUNT_AFTER.exec(label) ?? AMOUNT_BEFORE.exec(label) ?? KR_AMOUNT_WON.exec(label)
  return toNumber(m?.[1])
}

/** Keys that submit or activate what has focus: Enter (any modifier combo) and Space on a focused button. */
export function isSubmitKey(key: string): boolean {
  return /enter|return/i.test(key) || key === ' ' || /^space$/i.test(key)
}
