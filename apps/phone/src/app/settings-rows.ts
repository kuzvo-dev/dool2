// Phone app: the settings rows the v2 PC serves (ADR 0083): how much Dool2 does on its own (the level), payment
// methods, rename the PC, report a problem, start over, and My Doori. Raising the level, changing payment methods and
// starting over are signed with this phone's security-chip key (chip.ts); the PC checks them and says how it went.
import { levelSignText, resetSignText } from '@dool2/protocol/link'
import { payMethodLabel } from '@dool2/protocol/pay-methods'
import { doori, h, type IconName, icon, segBtn } from '../dom.js'
import { lang } from '../lang.js'
import { tDoori } from '../locales/doori-maker.js'
import { settingsRowsText } from '../locales/settings-rows.js'
import { chipSign } from './chip.js'
import { mark, type Overlay, send, st, trail } from './core.js'
import { dooriMakerSheet } from './doori-maker.js'
import { payAddSheet, paySheet } from './pay.js'
import { openOverlay, toast } from './shell.js'

export const tRows = settingsRowsText(lang)

type Level = 'ask' | 'auto' | 'full'
type Row = (ic: IconName, title: string, sub: string, right?: Node, onclick?: () => void) => HTMLElement

const LEVELS: Level[] = ['ask', 'auto', 'full']
const LEVEL_NAME: Record<Level, string> = {
  ask: tRows.levelAsk,
  auto: tRows.levelAuto,
  full: tRows.levelFull,
}
const LEVEL_SUB: Record<Level, string> = {
  ask: tRows.levelAskSub,
  auto: tRows.levelAutoSub,
  full: tRows.levelFullSub,
}

/** The overlays this module draws. */
export type RowsOverlay = Extract<Overlay, { kind: 'pay' | 'pay-add' | 'report' | 'doori' }>
export const isRowsOverlay = (ov: Overlay): ov is RowsOverlay =>
  ov?.kind === 'pay' || ov?.kind === 'pay-add' || ov?.kind === 'report' || ov?.kind === 'doori'

export function rowsSheet(ov: RowsOverlay): HTMLElement {
  if (ov.kind === 'pay') return paySheet()
  if (ov.kind === 'pay-add') return payAddSheet()
  if (ov.kind === 'doori') return dooriMakerSheet()
  return reportSheet()
}

/** My Doori: dress Doori up (kept on this phone). */
export function dooriRow(): HTMLElement {
  return h(
    'button',
    { class: 'set-row my-doori', onclick: () => openOverlay({ kind: 'doori' }) },
    doori('', 44),
    h(
      'span',
      { class: 'row-text' },
      h('span', { class: 'row-t', text: tDoori.myDoori }),
      h('span', { class: 'row-d', text: tDoori.myDooriSub }),
    ),
    icon('chevron'),
  )
}

/** The level: three steps; the current one is pressed. Nothing shows until the PC said which level it runs at. */
export function levelRows(row: Row): Node[] {
  const now = st.pc?.level
  if (!now) return []
  const seg = h('div', { class: 'seg' })
  for (const l of LEVELS)
    seg.append(segBtn(now === l, { text: LEVEL_NAME[l], onclick: () => void setLevel(l) }))
  return [row('hand', tRows.level, LEVEL_SUB[now]), h('div', { class: 'set-row' }, seg)]
}

async function setLevel(want: Level) {
  const now = st.pc?.level ?? 'ask'
  if (want === now) return
  mark(`level ${want}`)
  // Lowering only takes power away: no signature needed
  if (LEVELS.indexOf(want) < LEVELS.indexOf(now)) return send({ kind: 'level', level: want })
  if (want === 'full' && !st.pc?.spending?.cap) return toast(tRows.levelFullNeedsCap)
  if (!confirm(tRows.levelRaiseAsk(LEVEL_NAME[want]))) return
  const s = await chipSign((at) => levelSignText(want, at), tRows.levelTitle, LEVEL_NAME[want])
  if (!s.ok) return toast(s.why)
  return send({ kind: 'level', level: want, at: s.at, sig: s.sig, key: s.key })
}

/** Payment methods (ADR 0023): the main one and how many more; the sheet adds, orders and deletes them. */
export function payRow(row: Row): HTMLElement | undefined {
  const mine = st.profile?.payMethods
  if (!mine) return undefined
  return row(
    'card',
    tRows.payMethods,
    mine[0] ? tRows.payMain(payMethodLabel(mine[0], lang), mine.length - 1) : tRows.payNone,
    icon('chevron'),
    () => openOverlay({ kind: 'pay' }),
  )
}

/** Rename this PC (every phone sees the new name). */
export function renamePc() {
  if (!st.online) return toast(tRows.renameNeedsOnline)
  const name = prompt(tRows.renamePrompt, st.saved?.pcName ?? '')?.trim()
  if (!name || name === st.saved?.pcName) return
  void send({ kind: 'rename-pc', name: name.slice(0, 40) })
  toast(tRows.renamed(name.slice(0, 40)))
}

/** Report a problem: a row that opens the sheet. */
export function reportRow(row: Row): HTMLElement {
  return row('hand', tRows.reportProblem, tRows.reportProblemSub, icon('chevron'), () =>
    openOverlay({ kind: 'report' }),
  )
}

/** Start over: signed with the chip key over exactly what is cleared. */
export function resetRow(row: Row): HTMLElement {
  return row('trash', tRows.startOver, tRows.startOverSub, icon('chevron'), () => void resetAll())
}

async function resetAll() {
  if (!st.saved) return
  if (!confirm(tRows.resetAsk)) return
  const services = confirm(tRows.resetServicesAsk)
  const s = await chipSign((at) => resetSignText(at, services), tRows.resetTitle, tRows.startOver)
  if (!s.ok) return toast(s.why)
  mark(`reset (services ${services ? 'included' : 'kept'})`)
  toast(tRows.resetting)
  return send({ kind: 'reset', at: s.at, services, sig: s.sig, key: s.key })
}

function reportSheet() {
  const note = h('textarea', { class: 'field report-note' })
  note.id = 'report-note'
  note.rows = 3
  note.maxLength = 500
  note.placeholder = tRows.reportPh
  const go = h('button', { class: 'btn lg', text: st.online ? tRows.reportSend : tRows.reportNeedPc })
  go.disabled = !st.online
  go.onclick = () => {
    void send({
      kind: 'report',
      trail: [...trail],
      ...(note.value.trim() ? { note: note.value.trim() } : {}),
      app: navigator.userAgent,
    })
    mark('report sent')
    openOverlay(undefined)
  }
  return h(
    'section',
    { class: 'sheet float app-sheet rise report-sheet' },
    h(
      'button',
      { class: 'fbtn small sheet-x', label: tRows.close, onclick: () => openOverlay(undefined) },
      icon('close'),
    ),
    h(
      'div',
      { class: 'approve-head' },
      h('span', { class: 'tile sm mint' }, icon('hand', 'i')),
      h(
        'div',
        {},
        h('strong', { class: 'title-2', text: tRows.reportTitle }),
        h('span', { class: 'meta', text: tRows.reportKeepOn(st.saved?.pcName ?? '') }),
      ),
    ),
    note,
    go,
    h('p', { class: 'lock-note' }, icon('lock'), tRows.reportNote),
  )
}
