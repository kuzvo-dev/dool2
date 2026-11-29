// Cards Dool2 puts to the person (ADR 0063), on the desktop: the pure part. It turns a card into what the card shows
// (a title, one block per item with its kind's heading, a draft's rows); the person's picks are kept by @dool2/core
// AskPicks until they press Answer, so the DOM layer (renderer.ts) only paints and forwards clicks. The same answers go to agentd.answer() —
// the HTTP daemon's POST /answer and the phone's relay `answer`.

import type { AskItem } from '@dool2/core'
import type { AppText } from './locales/app.js'

/** One row of a draft preview. */
export interface DraftRow {
  key: string
  value: string
}

/** What one item shows. */
export interface AskItemView {
  id: string
  kind: AskItem['kind']
  heading: string
  text: string
  /** scope: what it covers. */
  scope?: string
  /** confirm: the draft's title and rows, and its body text (message/email). */
  draftTitle?: string
  draftRows?: DraftRow[]
  draftBody?: string
  options?: string[]
  /** Whether the person may write their own answer. */
  free: boolean
}

export function askItemView(item: AskItem, t: AppText): AskItemView {
  const a = t.ask
  const view: AskItemView = {
    id: item.id,
    kind: item.kind,
    heading: a.kinds[item.kind],
    text: item.text,
    free: item.kind === 'question' ? (item.allowOther ?? !item.options) : item.kind === 'confirm',
  }
  if (item.scope) view.scope = item.scope
  if (item.options) view.options = item.options
  if (item.draft) {
    const d = item.draft
    const rows: DraftRow[] = []
    if (d.to) rows.push({ key: a.to, value: d.to })
    if (d.subject) rows.push({ key: a.subject, value: d.subject })
    if (d.amountKrw !== undefined) rows.push({ key: a.amount, value: t.amount(d.amountKrw) })
    for (const r of d.details ?? []) rows.push(r)
    view.draftTitle = a.draftKinds[d.kind]
    view.draftRows = rows
    if (d.body) view.draftBody = d.body
  }
  return view
}
