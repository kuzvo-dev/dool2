// Cards that ask the person (ADR 0063): the shared shape between the engine (the `ask`/`approve` tools), the daemon
// (pending cards, answers), the desktop and the phone. Three kinds, any number batched into one card:
//   - scope: permission to reach somewhere ("read your card statements on the bank site?") — allow or not;
//   - confirm: an action shown as a draft before it happens (the message, the email, the payment details) — go ahead,
//     or not, with an optional correction;
//   - question: a choice or a fact only the person has — options, or free text.
// The answer resumes the same turn: the tool call waits for it. Nothing here is a secret; a payment draft shows masked
// values only. A confirm answer is the person's go-ahead for the draft, not a signature: money, contact and deletion
// still pass the gate (phone signature where the level needs one).

export type AskKind = 'scope' | 'confirm' | 'question'

export const ASK_KINDS: readonly AskKind[] = ['scope', 'confirm', 'question']

/** What a confirm card previews. Only public or masked facts. */
export interface AskDraft {
  kind: 'message' | 'email' | 'payment' | 'other'
  /** Who receives it (a name, a masked address) or where it pays. */
  to?: string
  subject?: string
  /** The message or email text, as it will be sent. */
  body?: string
  amountKrw?: number
  /** Further rows (date, seat, card ····1234). */
  details?: { key: string; value: string }[]
}

/** One question on a card. */
export interface AskItem {
  id: string
  kind: AskKind
  /** The question or the request, in the person's language. */
  text: string
  /** question: the choices. */
  options?: string[]
  /** question: whether the person may write their own answer besides the options. Default true without options. */
  allowOther?: boolean
  /** confirm: what is about to happen. */
  draft?: AskDraft
  /** scope: what the permission covers ("bank.example.com, card statements, read-only"). */
  scope?: string
}

/** A card: one or more items the person answers together. */
export interface AskCard {
  id: string
  items: AskItem[]
  createdAt: number
}

/** The person's answer to one item. */
export interface AskAnswer {
  itemId: string
  /** scope: allowed; confirm: go ahead. */
  yes?: boolean
  /** question: the chosen option. */
  choice?: string
  /** Free text: a written answer, or a correction to a draft. */
  text?: string
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function draftOf(v: unknown): AskDraft | undefined {
  if (!v || typeof v !== 'object') return undefined
  const d = v as Record<string, unknown>
  const kind = d.kind === 'message' || d.kind === 'email' || d.kind === 'payment' ? d.kind : 'other'
  const details = Array.isArray(d.details)
    ? d.details.flatMap((r) => {
        const row = r as Record<string, unknown>
        const key = str(row?.key)
        const value = str(row?.value)
        return key && value ? [{ key, value }] : []
      })
    : []
  const to = str(d.to)
  const subject = str(d.subject)
  const body = str(d.body)
  const amount = typeof d.amountKrw === 'number' && Number.isFinite(d.amountKrw) ? d.amountKrw : undefined
  return {
    kind,
    ...(to ? { to } : {}),
    ...(subject ? { subject } : {}),
    ...(body ? { body } : {}),
    ...(amount !== undefined ? { amountKrw: amount } : {}),
    ...(details.length > 0 ? { details } : {}),
  }
}

/**
 * Read the items of an `ask` call: `{ questions: [...] }`, or the single-question form `{ question, options?, kind? }`.
 * An `approve` call (`{ label, draft? }`) is one confirm item.
 */
export function askItemsFrom(tool: 'ask' | 'approve', args: unknown): AskItem[] {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  if (tool === 'approve') {
    const text = str(a.label) ?? str(a.text) ?? 'Go ahead?'
    const draft = draftOf(a.draft)
    return [{ id: 'q1', kind: 'confirm', text, ...(draft ? { draft } : {}) }]
  }
  const raw = Array.isArray(a.questions) ? a.questions : [a]
  const items: AskItem[] = []
  raw.forEach((r, i) => {
    const q = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
    const text = str(q.text) ?? str(q.question)
    if (!text) return
    const kind: AskKind = ASK_KINDS.includes(q.kind as AskKind) ? (q.kind as AskKind) : 'question'
    const options = Array.isArray(q.options)
      ? q.options.flatMap((o) => (typeof o === 'string' && o.trim() ? [o.trim()] : [])).slice(0, 8)
      : []
    const draft = draftOf(q.draft)
    const scope = str(q.scope)
    items.push({
      id: `q${i + 1}`,
      kind,
      text,
      ...(options.length > 0 ? { options } : {}),
      ...(typeof q.allowOther === 'boolean' ? { allowOther: q.allowOther } : {}),
      ...(draft ? { draft } : {}),
      ...(scope ? { scope } : {}),
    })
  })
  return items.slice(0, 6)
}

/** Keep only answers that fit their item (a choice among the options, unless free text is allowed). */
export function cleanAnswers(card: AskCard, answers: readonly AskAnswer[]): AskAnswer[] {
  const out: AskAnswer[] = []
  for (const item of card.items) {
    const a = answers.find((x) => x.itemId === item.id)
    if (!a) continue
    const text = typeof a.text === 'string' && a.text.trim() ? a.text.trim().slice(0, 2_000) : undefined
    if (item.kind === 'question') {
      const choice = typeof a.choice === 'string' && item.options?.includes(a.choice) ? a.choice : undefined
      const other = item.allowOther ?? !item.options
      if (choice === undefined && (text === undefined || !other)) continue
      out.push({ itemId: item.id, ...(choice !== undefined ? { choice } : {}), ...(text ? { text } : {}) })
      continue
    }
    if (typeof a.yes !== 'boolean') continue
    out.push({ itemId: item.id, yes: a.yes, ...(text ? { text } : {}) })
  }
  return out
}

/** The person's own words in an answer (for the provenance check of a pref). */
export function answerWords(answers: readonly AskAnswer[]): string[] {
  return answers.flatMap((a) => [a.choice, a.text].filter((t): t is string => typeof t === 'string'))
}

/** The answers as the brain reads them (model-facing). Items left unanswered say so. */
export function formatAnswers(card: AskCard, answers: readonly AskAnswer[]): string {
  const lines = ['The person answered:']
  for (const item of card.items) {
    const a = answers.find((x) => x.itemId === item.id)
    let said: string
    if (!a) said = 'no answer'
    else if (item.kind === 'scope') said = a.yes ? 'allowed' : 'not allowed'
    else if (item.kind === 'confirm') said = a.yes ? 'go ahead' : 'do not go ahead'
    else said = a.choice ?? ''
    if (a?.text) said = `${said}${said ? '; ' : ''}their words: ${JSON.stringify(a.text)}`
    lines.push(`- ${item.text} → ${said}`)
  }
  if (card.items.some((i) => i.kind === 'confirm')) {
    lines.push(
      'A go-ahead covers the draft as shown (with any correction). Money, contact and deletion still pass the approval gate when they run.',
    )
  }
  return lines.join('\n')
}

/** The person's picks on one card until they press Answer (desktop and phone share it). */
export class AskPicks {
  readonly card: AskCard
  readonly #picks = new Map<string, AskAnswer>()

  constructor(card: AskCard) {
    this.card = card
  }

  /** scope/confirm: yes or no. */
  setYes(itemId: string, yes: boolean): void {
    this.#picks.set(itemId, { ...this.#picks.get(itemId), itemId, yes })
  }

  /** question: an option. */
  choose(itemId: string, choice: string): void {
    const prev = this.#picks.get(itemId)
    this.#picks.set(itemId, { itemId, choice, ...(prev?.text ? { text: prev.text } : {}) })
  }

  /** Free text: an own answer, or a correction to a draft. Empty clears it. */
  write(itemId: string, text: string): void {
    const prev = this.#picks.get(itemId) ?? { itemId }
    const { text: _old, ...rest } = prev
    this.#picks.set(itemId, text.trim() ? { ...rest, text: text.trim() } : rest)
  }

  get(itemId: string): AskAnswer | undefined {
    return this.#picks.get(itemId)
  }

  /** Whether every item has an answer. */
  get complete(): boolean {
    return this.card.items.every((item) => {
      const a = this.#picks.get(item.id)
      if (!a) return false
      return item.kind === 'question' ? a.choice !== undefined || !!a.text : typeof a.yes === 'boolean'
    })
  }

  answers(): AskAnswer[] {
    return this.card.items.flatMap((i) => {
      const a = this.#picks.get(i.id)
      return a ? [a] : []
    })
  }
}
