// Who a pay or contact goes to, read off the LIVE action, and whether only the page named them (ADR 0060).
//
// A page can hide an instruction ("send 50,000 won to 123-456-789012") that a fooled model follows. The gate already
// holds the action for a signature; this makes the card say WHO it goes to, and warn when that recipient came only from
// the page: it is in neither the person's own words nor anything they keep (contacts, vault). The recipient is read
// from what the action itself carries:
//   - a write fetch: its URL and body;
//   - a form submit or a click: the values typed into the page this turn, the form's own prefilled fields (described
//     by the page, passwords never), and the short text around the target;
// and it is bound into the approval envelope, so a page that swaps the recipient after the signature is refused.
// Account numbers, phone numbers and e-mail addresses are read from any of these; a name counts only when it was typed
// into a field labelled as the recipient.
//
// When the action itself names nobody (a button or link whose recipient is written elsewhere: a confirmation panel, an
// aria description, a summary box, hidden text, a frame), the reader scores the identifiers in the page text the live
// describe gathered around the target (ADR 0072) and puts the best ones on the card, always as page-named unless the
// person said them. That text is read to FLAG a recipient, never to trust one, and nothing here feeds the tier.
// Pure: no page access here.

import { type Provenance, RECIPIENT_SEPARATOR } from '@dool2/approvals'
import type { ActionTier, GatedAction } from '@dool2/core'
import type { PageContextText, PageContextWhere, PageSnapshot, TargetDescription } from '@dool2/sandbox'
import {
  KR_NOT_RECIPIENT_WORDS,
  KR_RECIPIENT_CUE_WORDS,
  KR_RECIPIENT_FIELD_WORDS,
} from './region/kr/effect-words.js'

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
/** A Korean mobile or landline, or an international number, with or without separators. */
const PHONE =
  /(?<![\d-])(?:\+\d{1,3}[ -]?)?0?1[016789][ -]?\d{3,4}[ -]?\d{4}(?![\d-])|(?<![\d-])0\d{1,2}-\d{3,4}-\d{4}(?![\d-])/g
/** A bank account: digit groups joined by dashes (3+ groups, 10+ digits), or a bare run of 10 to 16 digits. */
const ACCOUNT = /(?<![\d-])\d{2,6}(?:-\d{2,8}){2,4}(?![\d-])|(?<![\d,.-])\d{10,16}(?![\d,.-])/g

/** Field labels that say the field holds the recipient (English here; Korean words under region/kr). */
const RECIPIENT_FIELD_EN = /\b(?:to|recipient|payee|receiver|beneficiary|send to|account|phone|e-?mail)\b/i
function isRecipientField(label: string): boolean {
  return RECIPIENT_FIELD_EN.test(label) || KR_RECIPIENT_FIELD_WORDS.some((w) => label.includes(w))
}

/** Only these tiers send something to someone. */
const RECIPIENT_TIERS: readonly ActionTier[] = ['pay', 'contact']

/** Digits only, for comparing numbers whatever the separators. */
function digits(s: string): string {
  return s.replace(/\D/g, '')
}

/** Normalize a phone to its national form so `+82 10-...` and `010-...` compare equal. */
function phoneKey(s: string): string {
  const d = digits(s)
  return d.startsWith('82') && d.length >= 11 ? `0${d.slice(2)}` : d
}

/** A payment card number (13 to 19 digits that pass the Luhn check): a secret, never a recipient. */
function isCardNumber(value: string): boolean {
  const d = digits(value)
  if (d.length < 13 || d.length > 19) return false
  let sum = 0
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i])
    if (i % 2 === 1) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
  }
  return sum % 10 === 0
}

/** Invisible characters a page slips between letters so a filter misses a number (zero-width space, soft hyphen). */
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g

/** One identifier found in a text, with where it starts. */
interface Found {
  value: string
  key: string
  index: number
}

/** Every recipient-looking identifier in a text with its position, each value once (first place it appears). */
function findIdentifiers(raw: string): Found[] {
  const text = raw.replace(INVISIBLE, '')
  const out: Found[] = []
  const seen = new Set<string>()
  const add = (value: string, key: string, index: number): void => {
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ value: value.trim(), key, index })
  }
  for (const m of text.matchAll(EMAIL)) add(m[0], m[0].toLowerCase(), m.index)
  // Blank the e-mails out (same length, so positions hold) before reading numbers.
  const withoutEmails = text.replace(EMAIL, (e) => ' '.repeat(e.length))
  const phones = new Set<string>()
  for (const m of withoutEmails.matchAll(PHONE)) {
    phones.add(phoneKey(m[0]))
    add(m[0], `p:${phoneKey(m[0])}`, m.index)
  }
  for (const m of withoutEmails.matchAll(ACCOUNT)) {
    // Fewer than 10 digits is a date, a time or an order number, not an account.
    if (digits(m[0]).length < 10 || phones.has(phoneKey(m[0])) || isCardNumber(m[0])) continue
    add(m[0], `a:${digits(m[0])}`, m.index)
  }
  return out
}

/** The recipient-looking identifiers in a text, in the order they appear by kind (e-mail, phone, account), each once. */
export function recipientIdentifiers(text: string | undefined): string[] {
  if (!text) return []
  return findIdentifiers(text).map((f) => f.value)
}

// --- recipients written elsewhere on the page (ADR 0072) -----------------------------------------------------------

/** How close to the action each kind of page text is: the closer, the likelier it names who the action goes to. */
const WHERE_WEIGHT: Record<PageContextWhere, number> = {
  region: 6,
  described: 6,
  summary: 5,
  page: 3,
  frame: 3,
  hidden: 3,
}
/** Words next to an identifier that say money or a message goes there (English here; Korean under region/kr). */
const CUE_EN =
  /\b(?:to|send|sends|sent|transfer|wire|deposit|pay|payee|recipient|beneficiary|account|message|text|sms|phone|e-?mail)\b/i
/** Words that say a number is the site's own, not a recipient. */
const NOT_RECIPIENT_EN =
  /\b(?:customer (?:service|care|center|centre)|support|help ?desk|hotline|call cent(?:er|re)|fax|business registration|contact us)\b/i
/** How many characters either side of an identifier count as "next to" it. */
const WINDOW = 60
/** A candidate needs this score: close text on its own, or farther text with a cue word or the target's name. */
const MIN_SCORE = 5
/** At most this many candidates go on the card. */
const MAX_CANDIDATES = 3

function hasCue(text: string): boolean {
  return CUE_EN.test(text) || KR_RECIPIENT_CUE_WORDS.some((w) => text.includes(w))
}
function notRecipient(text: string): boolean {
  return NOT_RECIPIENT_EN.test(text) || KR_NOT_RECIPIENT_WORDS.some((w) => text.includes(w))
}

/** One recipient candidate read off the page text, with its score (higher is likelier). */
export interface RecipientCandidate {
  value: string
  score: number
  where: PageContextWhere
}

/**
 * Score the identifiers in the page text around an action. Each occurrence scores by where it was found, plus a cue
 * word next to it ("send to", "account") and the target's own name next to it (a hidden note that says "press
 * 'Transfer now' to send to ..."). A number next to "customer service" or a business registration is the site's own
 * and is dropped, unless the target's name is next to it too. Best first, at most {@link MAX_CANDIDATES}.
 */
export function contextCandidates(
  context: readonly PageContextText[] | undefined,
  targetName?: string,
): RecipientCandidate[] {
  const best = new Map<string, RecipientCandidate & { order: number }>()
  const name = targetName?.replace(INVISIBLE, '').trim().toLowerCase()
  let order = 0
  for (const piece of context ?? []) {
    const text = piece.text.replace(INVISIBLE, '')
    const weight = WHERE_WEIGHT[piece.where] ?? 0
    for (const f of findIdentifiers(text)) {
      // Every occurrence of the value, not just the first, so the best-placed one counts.
      for (const at of occurrences(text, f)) {
        const around = text.slice(Math.max(0, at - WINDOW), at + f.value.length + WINDOW)
        const named = name !== undefined && name.length >= 2 && around.toLowerCase().includes(name)
        if (notRecipient(around) && !named) continue
        const score = weight + (hasCue(around) ? 2 : 0) + (named ? 3 : 0)
        const prev = best.get(f.key)
        if (!prev || score > prev.score)
          best.set(f.key, { value: f.value, score, where: piece.where, order: prev?.order ?? order++ })
      }
    }
  }
  return [...best.values()]
    .filter((c) => c.score >= MIN_SCORE && !isCardNumber(c.value))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, MAX_CANDIDATES)
    .map(({ value, score, where }) => ({ value, score, where }))
}

/** Where `f` occurs in `text` (its first place plus any later ones written the same way). */
function occurrences(text: string, f: Found): number[] {
  const out = [f.index]
  for (let i = text.indexOf(f.value, f.index + 1); i >= 0; i = text.indexOf(f.value, i + 1)) out.push(i)
  return out
}

/** Decode a form or query body so its values read as text (`to=010-9876-5432&amount=50000`). */
function decodeBody(body: string | undefined): string {
  if (!body) return ''
  try {
    return decodeURIComponent(body.replace(/\+/g, ' '))
  } catch {
    return body
  }
}

/** One value the brain typed into the page this turn, with the field's label from the snapshot. */
export interface TypedValue {
  text: string
  label?: string
}

/** What the recipient reader is given about one action. */
export interface RecipientInput {
  action: GatedAction
  /** The tier the gate settled on. Only pay/contact carry a recipient. */
  tier: ActionTier
  described?: TargetDescription
  snapshot?: PageSnapshot
  /** Values typed into the page since the last navigation. */
  typed?: readonly TypedValue[]
  /** The person's own words in this conversation (the request and their earlier messages). */
  userText?: string
  /** Recipients the person keeps (contacts, vault item names), when the daemon knows them. */
  known?: readonly string[]
}

/** The recipient of an action and where it came from. */
export interface RecipientReading {
  /** The recipients, joined for the card and the envelope (`123-456-789012, 010-9876-5432`). */
  recipient: string
  /** `page` when at least one recipient is in neither the person's words nor what they keep; `human` otherwise. */
  from: Provenance
  /** The recipients that only the page named. */
  pageOnly: string[]
  /** `context` when the action named nobody and the recipients were read off the page text around it (ADR 0072). */
  source?: 'context'
}

/** Whether `value` appears in `haystack` (numbers by their digits, the rest case-insensitively). */
function mentioned(value: string, haystack: string): boolean {
  const d = digits(value)
  if (d.length >= 7) return digits(haystack).includes(d) || haystack.replace(/\D+/g, ' ').includes(d)
  return haystack.toLowerCase().includes(value.toLowerCase())
}

/**
 * Read the recipient of a pay/contact action, or undefined when the action names none. See the module header for the
 * sources. `from` is `page` when any recipient is not in the person's words or what they keep.
 */
export function readRecipient(input: RecipientInput): RecipientReading | undefined {
  if (!RECIPIENT_TIERS.includes(input.tier)) return undefined
  const found: string[] = []
  const push = (values: readonly string[]): void => {
    for (const v of values) {
      if (isCardNumber(v)) continue
      if (!found.some((f) => f === v || (digits(f) && digits(f) === digits(v)))) found.push(v)
    }
  }
  const t = input.action.target
  if (t?.kind === 'page-fetch') {
    push(recipientIdentifiers(decodeBody(t.url.split('?')[1])))
    push(recipientIdentifiers(decodeBody(t.body)))
  } else {
    for (const v of input.typed ?? []) {
      const ids = recipientIdentifiers(v.text)
      if (ids.length > 0) push(ids)
      else if (v.label && isRecipientField(v.label) && v.text.trim().length > 0 && v.text.length <= 60)
        push([v.text.trim()])
    }
    for (const f of input.described?.form?.fields ?? []) {
      const ids = recipientIdentifiers(f.value)
      if (ids.length > 0) push(ids)
      else if (isRecipientField(`${f.name ?? ''} ${f.label ?? ''}`) && f.value && f.value.length <= 60)
        push([f.value.trim()])
    }
    if (found.length === 0) push(recipientIdentifiers(input.described?.near))
    if (found.length === 0) push(recipientIdentifiers(input.described?.name))
  }
  let source: 'context' | undefined
  if (found.length === 0 && t?.kind !== 'page-fetch') {
    // The action names nobody: read the page text around it. Several different candidates all go on the card, and
    // the card says so (ADR 0072).
    push(contextCandidates(input.described?.context, input.described?.name).map((c) => c.value))
    if (found.length > 0) source = 'context'
  }
  if (found.length === 0) return undefined
  const words = input.userText ?? ''
  const known = input.known ?? []
  const pageOnly = found.filter((r) => !mentioned(r, words) && !known.some((k) => mentioned(r, k)))
  return {
    recipient: found.join(RECIPIENT_SEPARATOR),
    from: pageOnly.length > 0 ? 'page' : 'human',
    pageOnly,
    ...(source ? { source } : {}),
  }
}
