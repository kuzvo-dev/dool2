// Phone app: cards that ask the person (ADR 0063) — a scope permission, a draft to confirm, a question with options —
// batched on one card, answered together as a bottom sheet. The answer resumes the same turn on the PC. A go-ahead is
// not a signature: money, contact and deletion still come as approval cards.
import { type AskCard, AskPicks } from '@dool2/core'
import type { AskCardWire } from '@dool2/protocol'
import { doori, h, icon } from '../dom.js'
import { lang } from '../lang.js'
import { askText } from '../locales/ask.js'
import { send, st } from './core.js'
import { openOverlay, render, toast } from './shell.js'

export const tAsk = askText(lang)

/** The picks on the card being answered (kept across redraws until it is sent or closed) */
let picks: AskPicks | undefined

/** The open cards changed: keep the list, open the newest one if nothing else is on screen */
export function gotAsks(cards: AskCardWire[]): void {
  const before = new Set(st.asks.map((c) => c.id))
  st.asks = cards
  const fresh = cards.find((c) => !before.has(c.id))
  if (fresh && !st.overlay && st.screen.name === 'app') openOverlay({ kind: 'ask', id: fresh.id })
  if (st.overlay?.kind === 'ask' && !cards.some((c) => c.id === (st.overlay as { id: string }).id))
    st.overlay = undefined
}

export function askSheet(id: string): HTMLElement {
  const card = st.asks.find((c) => c.id === id)
  const sheet = h('section', { class: 'sheet float app-sheet rise ask-sheet' })
  if (!card) return sheet
  if (picks?.card.id !== card.id) picks = new AskPicks(card as AskCard)
  const p = picks
  sheet.append(
    h(
      'div',
      { class: 'approve-head' },
      doori('asking', 40),
      h('strong', { class: 'title-2', text: tAsk.title(card.items.length) }),
    ),
  )
  const answer = h('button', { class: 'btn lg', text: tAsk.send })
  const refresh = () => {
    answer.disabled = !p.complete || !st.online
  }
  for (const item of card.items) {
    const block = h(
      'div',
      { class: 'ask-item' },
      h('p', {
        class: 'over',
        text: { scope: tAsk.kindScope, confirm: tAsk.kindConfirm, question: tAsk.kindQuestion }[item.kind],
      }),
      h('p', { class: 'ask-text', text: item.text }),
    )
    if (item.scope) block.append(h('p', { class: 'meta', text: item.scope }))
    const d = item.draft
    if (d) {
      const kv = h('dl', { class: 'kv' })
      const row = (k: string, v?: string) => v && kv.append(h('dt', { text: k }), h('dd', { text: v }))
      row(
        {
          message: tAsk.draftMessage,
          email: tAsk.draftEmail,
          payment: tAsk.draftPayment,
          other: tAsk.draftOther,
        }[d.kind],
        ' ',
      )
      row(tAsk.to, d.to)
      row(tAsk.subject, d.subject)
      if (d.amountKrw !== undefined) row(tAsk.amount, tAsk.won(d.amountKrw))
      for (const r of d.details ?? []) row(r.key, r.value)
      block.append(kv)
      if (d.body) block.append(h('p', { class: 'ask-body', text: d.body }))
    }
    const chips = h('div', { class: 'chips' })
    const got = p.get(item.id)
    const chip = (label: string, on: () => void, selected: boolean) => {
      const b = h('button', { class: selected ? 'chip on' : 'chip', text: label })
      b.onclick = () => {
        on()
        for (const c of chips.querySelectorAll('.chip')) c.classList.toggle('on', c === b)
        refresh()
      }
      return b
    }
    if (item.kind === 'question') {
      for (const o of item.options ?? []) chips.append(chip(o, () => p.choose(item.id, o), got?.choice === o))
    } else {
      const [yes, no] = item.kind === 'scope' ? [tAsk.allow, tAsk.deny] : [tAsk.go, tAsk.stop]
      chips.append(
        chip(yes, () => p.setYes(item.id, true), got?.yes === true),
        chip(no, () => p.setYes(item.id, false), got?.yes === false),
      )
    }
    block.append(chips)
    const free = item.kind === 'question' ? (item.allowOther ?? !item.options) : item.kind === 'confirm'
    if (free) {
      const input = h('input', { class: 'field ask-input' }) as HTMLInputElement
      input.id = `ask-${item.id}`
      input.placeholder = item.kind === 'confirm' ? tAsk.fix : tAsk.other
      input.value = got?.text ?? ''
      input.oninput = () => {
        p.write(item.id, input.value)
        refresh()
      }
      block.append(input)
    }
    if (item.kind === 'confirm') block.append(h('p', { class: 'meta' }, icon('lock', 'i'), tAsk.goStillAsks))
    sheet.append(block)
  }
  answer.onclick = () => {
    void send({ kind: 'card-answer', id: card.id, answers: p.answers() })
    picks = undefined
    st.asks = st.asks.filter((c) => c.id !== card.id)
    openOverlay(undefined)
    toast(tAsk.answered)
  }
  refresh()
  sheet.append(
    answer,
    h('button', {
      class: 'btn-ghost wide',
      text: tAsk.later,
      onclick: () => {
        openOverlay(undefined)
        render()
      },
    }),
  )
  return sheet
}
