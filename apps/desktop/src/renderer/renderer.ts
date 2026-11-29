// The chat window (v2). It fills the 3-column shell (index.html) with the shared design-system parts (@dool2/ui): a
// left nav + Now live tasks, the center chat (character avatar, bubbles, quick replies, date separators, a floating
// composer), and the right "Dool2's screen" pane (a live browser card, an up-next queue, a privacy footer). It wires
// each to the in-process daemon through the preload bridge (window.dool2):
//   - send + stream  -> agentd.send turn events, mapped to one friendly line by lineFor (lines.ts); raw tool JSON
//                        never reaches the screen.
//   - Dool2's screen -> the hidden-browser screencast mirror (watchBrowser); the card shell is from the design.
//   - up next        -> agentd.pending() approval cards, plus the seeded demo queue.
//   - hand-off       -> a tab handed to the person for a CAPTCHA or an identity check (ADR 0056): a card in the chat with
//                        "show on this PC" (the pane shows that tab live; clicks, typing and scrolls go into it) and
//                        "Done" (the tab goes back to Dool2 and its turn continues).
//   - My Dool2       -> the autonomy level (ADR 0047) + the new-skill draft review (ADR 0046).
// With no live daemon data yet, a seeded demo world (locales/seed.ts) makes it a full, working screen offline — the
// same role the base smoke's seed played. Screens the v2 daemon has no data for (Explore, full Tasks history) keep
// the look with a "coming soon" state rather than faking data.

import type { AgentdEvent, HandoffChange, StopSummary } from '@dool2/agentd'
import { type AskAnswer, type AskCard, AskPicks, type AutonomyLevel } from '@dool2/core'
import type { MemoryEntry } from '@dool2/engine'
import type { Lang } from '@dool2/i18n'
import { askItemView } from './ask.js'
import {
  coverageText,
  type DraftActionResult,
  DraftsController,
  type DraftsSnapshot,
  draftRow,
} from './drafts.js'
import { frameView } from './frame.js'
import { LEVELS } from './levels.js'
import { lineFor, type UiLine } from './lines.js'
import { type AppText, appText, type Tab } from './locales/app.js'
import { seedDevice, seedNextUp, seedNow, seedScreen, seedThread } from './locales/seed.js'
import { memoryGroups } from './memory.js'

type BrainId = 'claude' | 'codex' | 'pi' | 'demo'
/** The AI choices on this computer and which one runs (from the main process; never a key). */
interface BrainScreen {
  current: BrainId
  options: { id: BrainId; state: keyof AppText['brain']['states']; experimental?: boolean }[]
}

/** One pending approval card from the daemon (agentd.pending()); only the public facts reach the screen. */
interface PendingCard {
  label: string
  amountKrw?: number
}

interface Dool2Api {
  typing?: () => Promise<void>
  config(): Promise<{ lang: Lang; level: AutonomyLevel; smoke: boolean; view: string }>
  pairing(): Promise<{
    code: string
    paired: boolean
    qrSvg?: string
    offerUrl?: string
    legacyQrSvg?: string
    recoveryCode?: string
    osCheck?: boolean
  }>
  recoveryCodeKept(): Promise<void>
  forgetPhone(code?: string): Promise<{ ok: boolean; reason?: string }>
  send(text: string): Promise<void>
  setLevel(level: AutonomyLevel): Promise<void>
  watchBrowser(on: boolean): Promise<void>
  pending(): Promise<PendingCard[]>
  drafts(): Promise<DraftsSnapshot>
  approveDraft(id: string): Promise<DraftActionResult>
  discardDraft(id: string): Promise<DraftActionResult>
  handoffShow(tabId: number, on: boolean): Promise<boolean>
  handoffInput(tabId: number, input: unknown): Promise<unknown>
  handoffDone(tabId: number): Promise<boolean>
  onHandoff(cb: (change: HandoffChange) => void): void
  answer(id: string, answers: AskAnswer[]): Promise<{ ok: boolean; reason?: string }>
  memory(): Promise<MemoryEntry[]>
  forgetMemory(id: string): Promise<boolean>
  stop(): Promise<StopSummary>
  onStopped(cb: (summary: StopSummary) => void): void
  brains(): Promise<BrainScreen>
  setBrain(
    choice: BrainId,
    apiKey?: string,
  ): Promise<{ ok: boolean; error?: keyof AppText['brain']['errors'] }>
  onEvent(cb: (event: AgentdEvent) => void): void
  onBrowserFrame(cb: (dataUrl: string | null) => void): void
  onUserMessage(cb: (text: string) => void): void
  ready(summary: string): void
}

declare global {
  interface Window {
    dool2: Dool2Api
  }
}

const api = window.dool2
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const SVG = 'http://www.w3.org/2000/svg'

/** Line-icon paths, copied from the design mock (docs/design/screens/src/PC.dc.html). Stroked, no fill. */
const ICONS: Record<string, string> = {
  chat: '<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/>',
  tasks: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 10l2.5 2.5L16 8M8 16h8"/>',
  explore: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  laptop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  wave: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  cart: '<path d="M3 4h2l2.4 11h10.2L20 7H6.2"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/>',
  box: '<path d="M3 7.5L12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5l9 4.5 9-4.5M12 12v9"/>',
  shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
  alert: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.5v.5"/>',
}

function icon(name: keyof typeof ICONS | string, cls = 'i'): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', cls)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = ICONS[name] ?? ''
  return svg
}

type Kid = Node | string | null | undefined
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  for (const k of kids) {
    if (k == null) continue
    node.append(typeof k === 'string' ? document.createTextNode(k) : k)
  }
  return node
}

/** The Dool2 character, as an <img> of the shared webp set (idle / working / done …). */
function doori(mood: 'idle' | 'working' | 'done', cls: string): HTMLImageElement {
  const img = el('img', cls)
  img.src = `doori/${mood}.webp`
  img.alt = ''
  return img
}

const TABS: Tab[] = ['talk', 'tasks', 'explore', 'me']
const TAB_ICON: Record<Tab, string> = { talk: 'chat', tasks: 'tasks', explore: 'explore', me: 'person' }

let t: AppText
let tab: Tab = 'talk'
let working = false
let pending: PendingCard[] = []
/** The seeded + live chat thread, kept across tab switches. */
let threadEl: HTMLElement
/** The current run's work steps, so we replace the last one instead of stacking forever. */
let workRow: HTMLElement | undefined
const drafts = new DraftsController({
  list: () => api.drafts(),
  approve: (id) => api.approveDraft(id),
  discard: (id) => api.discardDraft(id),
})

// ── Left nav ───────────────────────────────────────────
function tasksCount(): number {
  return pending.length + seedNow.filter((n) => n.tone === 'ask').length
}

function navItem(which: Tab): HTMLButtonElement {
  const b = el('button', `navi${which === tab ? ' on' : ''}`)
  b.type = 'button'
  b.append(icon(TAB_ICON[which]))
  if (which === 'tasks') {
    b.append(el('span', 'grow', t.tabs[which]))
    const n = tasksCount()
    if (n > 0) b.append(el('span', 'count', String(n)))
  } else {
    b.append(el('span', undefined, t.tabs[which]))
  }
  b.addEventListener('click', () => setTab(which))
  return b
}

function nowItem(item: (typeof seedNow)[number]): HTMLElement {
  const row = el('div', `now-item${item.tone === 'ask' ? ' ask' : ''}`)
  row.append(el('i', `dot ${item.tone === 'ask' ? 'ask' : 'work pulse'}`))
  const body = el('div', 'now-body', el('b', undefined, item.title))
  if (item.desc) body.append(el('div', 'meta', item.desc))
  else if (item.amount) body.append(el('div', 'meta mono', item.amount))
  row.append(body)
  if (item.count) row.append(el('span', 'now-count mono', item.count))
  else row.append(icon('chevron'))
  return row
}

function deviceFoot(): HTMLElement {
  const foot = el('div', 'side-foot')
  const body = el(
    'div',
    'dev',
    el('div', 'dev-name', seedDevice.name),
    el('div', 'dev-state meta', el('i', 'dot'), seedDevice.on),
  )
  foot.append(icon('laptop'), body)
  return foot
}

function buildSide(): void {
  const brand = el('div', 'brand')
  const mark = el('img', 'brand-mark')
  mark.src = 'doori/mark.svg'
  mark.alt = ''
  const wm = el('span', 'wordmark')
  wm.innerHTML = 'dool<sup>2</sup>'
  brand.append(mark, wm, el('span', 'brand-small meta', t.brandSmall))

  const tabs = el('div', 'side-tabs')
  for (const which of TABS) tabs.append(navItem(which))

  const now = el('section', 'now')
  now.append(el('h2', 'over', t.nowHead), el('div', 'now-list', ...seedNow.map(nowItem)))

  const side = $('side')
  side.setAttribute('aria-label', t.navLabel)
  side.replaceChildren(brand, tabs, now, el('div', 'grow'), deviceFoot())
}

// ── Center: header, chat, composer ─────────────────────
function buildHead(): HTMLElement {
  const head = el('header', 'head')
  const status = el('div', 'head-status meta', el('i', 'dot'), t.headStatus)
  const search = el('button', 'btn-ghost sm', icon('search'), t.search)
  search.type = 'button'
  head.append(
    doori('working', 'head-av bob'),
    el('div', 'head-id', el('div', 'head-name', t.doori), status),
    search,
  )
  return head
}

function sep(label: string): HTMLElement {
  return el('div', 'sep', label)
}

function whoRow(): HTMLElement {
  return el('div', 'who', doori('idle', 'who-av'), t.doori, el('span', 'meta', seedThread.time))
}

function bubble(text: string): HTMLElement {
  return el('div', 'bubble', text)
}

function meBubble(text: string, withReact = false): HTMLElement {
  const b = el('div', 'bubble me', text)
  if (withReact) b.append(el('span', 'react', doori('done', 'react-av')))
  return b
}

function doneRow(done: { text: string; meta: string }): HTMLElement {
  const grow = el('div', 'grow')
  grow.append(done.text, ' ', el('span', 'meta', done.meta))
  const chev = icon('chevron', 'i chev')
  return el('div', 'done-row', icon('check'), grow, chev)
}

function chipsRow(chips: readonly string[]): HTMLElement {
  const row = el('div', 'quick-row')
  for (const c of chips) {
    const b = el('button', 'chip', c)
    b.type = 'button'
    b.addEventListener('click', () => void submit(c))
    row.append(b)
  }
  return row
}

/** Build the seeded thread once (design mock). Live messages append to it afterwards. */
function buildThread(): void {
  threadEl = el('div', 'thread')
  threadEl.append(
    sep(t.dayYesterday),
    doneRow(seedThread.done),
    sep(t.dayToday),
    whoRow(),
    bubble(seedThread.dooriMorning),
    bubble(seedThread.dooriLunch),
    chipsRow(seedThread.chips),
    meBubble(seedThread.me, true),
    bubble(seedThread.dooriKtx),
  )
}

function buildComposer(): HTMLFormElement {
  const form = el('form', 'composer-dock')
  const comp = el('div', 'composer float')
  const attach = el('button', 'cbtn')
  attach.type = 'button'
  attach.setAttribute('aria-label', t.attachAria)
  attach.append(icon('plus'))
  const input = el('input', 'ask')
  input.id = 'ask'
  input.type = 'text'
  input.autocomplete = 'off'
  input.placeholder = t.placeholder
  const mic = el('button', 'cbtn')
  mic.type = 'button'
  mic.setAttribute('aria-label', t.voiceAria)
  mic.append(icon('mic'))
  const go = el('button', 'cbtn go')
  go.type = 'submit'
  go.append(icon('wave'), t.voice)
  comp.append(attach, input, mic, go)
  form.append(el('div', 'inner', comp))
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void submit(input.value)
  })
  // Typing starts the AI ahead of the message (ADR 0073); at most every 20 s, the daemon ignores a warm one anyway.
  let warmedAt = 0
  input.addEventListener('input', () => {
    const now = Date.now()
    if (now - warmedAt < 20_000) return
    warmedAt = now
    void api.typing?.().catch(() => {})
  })
  return form
}

function scrollDown(): void {
  const c = $('center')
  c.scrollTop = c.scrollHeight
}

function addUser(text: string): void {
  workRow = undefined
  threadEl.append(meBubble(text))
  scrollDown()
}

/** Map one daemon line onto the thread (same discipline as the base chat: friendly lines, never raw tool JSON). */
function addLine(line: UiLine): void {
  if (line.role === 'work') {
    if (!workRow) {
      workRow = el('div', 'who meta')
      workRow.append(el('i', 'dot work pulse'), el('span', 'step'))
      threadEl.append(workRow)
    }
    const step = workRow.querySelector('.step')
    if (step) step.textContent = t.work[line.key]
    scrollDown()
    return
  }
  workRow = undefined
  if (line.role === 'dool2') threadEl.append(bubble(line.text))
  else if (line.role === 'note') threadEl.append(el('div', 'sep', line.text))
  else if (line.role === 'blocked') threadEl.append(el('div', 'sep', t.blocked(line.label)))
  else if (line.role === 'approval') threadEl.append(approvalCard(line))
  scrollDown()
}

function approvalCard(line: Extract<UiLine, { role: 'approval' }>): HTMLElement {
  const card = el('article', 'card ask')
  card.append(el('div', 'card-label', icon('lock'), t.approvalTitle))
  card.append(el('div', 'row-t', line.label))
  if (line.amountKrw !== undefined) card.append(el('div', 'kv-money mono', t.amount(line.amountKrw)))
  if (line.recipient !== undefined) card.append(el('div', 'meta mono', t.approvalTo(line.recipient)))
  // A recipient only the page named: the one line a page-hidden instruction cannot hide (ADR 0060).
  // Several recipients only the page named: show them all and say to check which one (ADR 0072).
  if (line.pageOnlyRecipient)
    card.append(
      el('div', 'warn', icon('alert'), line.severalRecipients ? t.severalRecipients : t.pageOnlyRecipient),
    )
  card.append(el('div', 'meta', t.approvalHint))
  return card
}

// ── Hand-off: a tab the person does themselves (ADR 0056) ─────────────
/** The hand-off cards in the chat by tab, and the tab shown in the pane now. */
const handoffCards = new Map<number, HTMLElement>()
let shownTab: number | undefined
let smokeRun = false

function handoffCard(view: HandoffChange['view']): HTMLElement {
  const card = el('article', 'card ask handoff-card')
  card.append(el('div', 'card-label', icon('shield'), t.handoff.title))
  card.append(el('div', 'row-t', view.reason))
  const show = el('button', 'btn-ghost sm', t.handoff.showHere)
  show.type = 'button'
  show.addEventListener('click', () => void showHandoff(view.tabId))
  const done = el('button', 'btn sm', t.handoff.done)
  done.type = 'button'
  done.addEventListener('click', () => void api.handoffDone(view.tabId))
  card.append(el('div', 'handoff-actions', show, done))
  return card
}

function onHandoff(change: HandoffChange): void {
  const tabId = change.view.tabId
  if (change.type === 'start') {
    const card = handoffCard(change.view)
    handoffCards.set(tabId, card)
    workRow = undefined
    threadEl.append(card)
    scrollDown()
    if (smokeRun) void showHandoff(tabId)
    return
  }
  if (change.type !== 'end') return
  const card = handoffCards.get(tabId)
  handoffCards.delete(tabId)
  card
    ?.querySelector('.handoff-actions')
    ?.replaceWith(el('div', 'meta', change.end.outcome === 'done' ? t.handoff.ended : t.handoff.cancelled))
  if (shownTab === tabId) hideHandoff()
}

/** "Show on this PC": the pane shows the handed-over tab live, with a hint and the Done button. */
async function showHandoff(tabId: number): Promise<void> {
  const ok = await api.handoffShow(tabId, true).catch(() => false)
  if (!ok && !smokeRun) return
  shownTab = tabId
  document.querySelector('.workcard')?.classList.add('handoff-on')
  const card = handoffCards.get(tabId)
  card?.querySelector('.handoff-actions .btn-ghost')?.replaceWith(el('span', 'meta', t.handoff.showing))
  const done = el('button', 'btn sm', t.handoff.done)
  done.type = 'button'
  done.addEventListener('click', () => void api.handoffDone(tabId))
  const bar = el('div', 'handoff-bar', el('span', 'meta grow', t.handoff.paneHint), done)
  bar.id = 'handoff-bar'
  document.getElementById('handoff-bar')?.remove()
  document.querySelector('.workcard .screen')?.before(bar)
}

function hideHandoff(): void {
  shownTab = undefined
  document.getElementById('handoff-bar')?.remove()
  document.querySelector('.workcard')?.classList.remove('handoff-on')
  if (!smokeRun) void api.watchBrowser(true)
}

/** Keys that go into the handed-over tab as a named key; anything else printable goes in as text. */
const HANDOFF_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
])

function wireHandoffInput(): void {
  const frame = document.getElementById('screen-frame') as HTMLImageElement | null
  frame?.addEventListener('click', (e) => {
    if (shownTab === undefined) return
    const r = frame.getBoundingClientRect()
    if (!r.width || !r.height) return
    void api.handoffInput(shownTab, {
      action: 'tap',
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    })
  })
  frame?.addEventListener(
    'wheel',
    (e) => {
      if (shownTab === undefined) return
      e.preventDefault()
      void api.handoffInput(shownTab, {
        action: 'scroll',
        dy: Math.round(e.deltaY) || (e.deltaY > 0 ? 1 : -1),
      })
    },
    { passive: false },
  )
  document.addEventListener('keydown', (e) => {
    if (shownTab === undefined || e.metaKey || e.ctrlKey || e.altKey) return
    // Typing in the chat box stays in the chat.
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    if (HANDOFF_KEYS.has(e.key)) void api.handoffInput(shownTab, { action: 'key', key: e.key })
    else if (e.key.length === 1) void api.handoffInput(shownTab, { action: 'text', text: e.key })
    else return
    e.preventDefault()
  })
}

/** A big stop happened (here or on the phone): say what was stopped, and clear the approvals shown as waiting. */
function onStopped(summary: StopSummary): void {
  workRow = undefined
  threadEl.append(el('div', 'sep', t.stopped(summary)))
  scrollDown()
  if (summary.approvals > 0) {
    pending = []
    document.querySelector('.nextup')?.replaceWith(nextUpList())
  }
}

/** Open cards by id, so an `answer` event (from the phone, say) can close the card here too. */
const askCards = new Map<string, HTMLElement>()

/** A card Dool2 puts to the person (ADR 0063): every item on one card, answered together. */
function askCard(card: AskCard): HTMLElement {
  const picks = new AskPicks(card)
  const box = el('article', 'card ask ask-card')
  box.append(el('div', 'card-label', icon('chat'), t.ask.title(card.items.length)))
  const send = el('button', 'btn sm', t.ask.send)
  send.type = 'button'
  const note = el('div', 'meta')
  const refresh = (): void => {
    send.disabled = !picks.complete
  }
  for (const item of card.items) {
    const v = askItemView(item, t)
    const block = el('section', `ask-item ask-${v.kind}`)
    block.append(el('div', 'ask-kind', v.heading), el('div', 'row-t', v.text))
    if (v.scope) block.append(el('div', 'meta mono', v.scope))
    if (v.draftTitle) {
      const draft = el('div', 'ask-draft')
      draft.append(el('div', 'ask-draft-title', v.draftTitle))
      for (const r of v.draftRows ?? [])
        draft.append(el('div', 'ask-row', el('span', 'k', r.key), el('span', 'v', r.value)))
      if (v.draftBody) draft.append(el('div', 'ask-body', v.draftBody))
      block.append(draft)
    }
    const choices = el('div', 'ask-choices')
    const pick = (label: string, on: () => void, value: string): HTMLButtonElement => {
      const b = el('button', 'chip', label)
      b.type = 'button'
      b.dataset.value = value
      b.addEventListener('click', () => {
        on()
        for (const c of choices.querySelectorAll('.chip')) c.classList.toggle('on', c === b)
        refresh()
      })
      return b
    }
    if (v.kind === 'scope') {
      choices.append(
        pick(t.ask.allow, () => picks.setYes(v.id, true), 'yes'),
        pick(t.ask.deny, () => picks.setYes(v.id, false), 'no'),
      )
    } else if (v.kind === 'confirm') {
      choices.append(
        pick(t.ask.go, () => picks.setYes(v.id, true), 'yes'),
        pick(t.ask.stop, () => picks.setYes(v.id, false), 'no'),
      )
    } else {
      for (const o of v.options ?? []) choices.append(pick(o, () => picks.choose(v.id, o), o))
    }
    block.append(choices)
    if (v.free) {
      const input = el('input', 'ask-text') as HTMLInputElement
      input.placeholder = v.kind === 'confirm' ? t.ask.fixPlaceholder : t.ask.other
      input.addEventListener('input', () => {
        picks.write(v.id, input.value)
        refresh()
      })
      block.append(input)
    }
    box.append(block)
  }
  send.addEventListener('click', () => {
    if (!picks.complete) {
      note.textContent = t.ask.needAll
      return
    }
    send.disabled = true
    void api.answer(card.id, picks.answers()).then((r) => {
      if (r.ok) closeAsk(card.id, t.ask.answered)
      else send.disabled = false
    })
  })
  refresh()
  box.append(el('div', 'draft-actions', send), note)
  askCards.set(card.id, box)
  return box
}

function closeAsk(id: string, text: string): void {
  const box = askCards.get(id)
  if (!box) return
  askCards.delete(id)
  box.classList.add('done')
  for (const c of box.querySelectorAll('button, input')) (c as HTMLButtonElement).disabled = true
  box.append(el('div', 'meta', text))
}

// ── Center views ───────────────────────────────────────
function comingView(): HTMLElement {
  const box = el('div', 'coming')
  box.append(doori('idle', 'coming-emoji'), el('h2', undefined, t.comingSoon), el('p', 'meta', t.comingHint))
  return box
}

function levelOption(lvl: AutonomyLevel, current: AutonomyLevel): HTMLButtonElement {
  const b = el('button', `level-opt${lvl === current ? ' on' : ''}`)
  b.type = 'button'
  b.append(
    el('div', undefined, el('div', 'lo-name', t.levels[lvl].name), el('div', 'lo-desc', t.levels[lvl].desc)),
  )
  if (lvl === current) b.append(icon('check', 'i lo-mark'))
  b.addEventListener('click', () => {
    void api.setLevel(lvl)
    renderMe(lvl)
  })
  return b
}

let currentLevel: AutonomyLevel = 'ask'
/** The tab/section the smoke run screenshots (DOOL2_SMOKE_VIEW). */
let smokeView = ''

function meView(): HTMLElement {
  const view = el('div', 'me-view')
  const level = el('section', 'me-sec')
  level.append(el('h3', undefined, t.levelLabel), el('p', 'sub', t.levelSub))
  level.append(el('div', 'level-opts', ...LEVELS.map((l) => levelOption(l, currentLevel))))

  // Which AI Dool2 uses (ADR 0067): the installed programs, the API-key path and the demo, picked with one click.
  const brain = el('section', 'me-sec')
  brain.id = 'brain-sec'
  brain.append(el('h3', undefined, t.brain.title), el('p', 'sub', t.brain.intro))
  brain.append(el('div', 'level-opts brain-opts'))

  // Phone pairing (ADR 0047): the pairing code the phone enters, and the live connection status. From api.pairing().
  const pair = el('section', 'me-sec')
  pair.id = 'pair-sec'
  pair.append(el('h3', undefined, t.pair.title), el('p', 'sub', t.pair.intro))
  pair.append(el('div', 'pair-body'))

  const review = el('section', 'me-sec')
  review.id = 'review-sec'
  review.append(el('h3', undefined, t.review.title), el('p', 'sub', t.review.intro))
  review.append(el('div', 'drafts', el('div', 'draft-status', t.review.empty)))

  // What Dool2 knows (ADR 0061): the ledger lines, each with a delete button.
  const memory = el('section', 'me-sec')
  memory.id = 'memory-sec'
  memory.append(el('h3', undefined, t.memory.title), el('p', 'sub', t.memory.intro))
  memory.append(el('div', 'memory-list', el('div', 'draft-status', t.memory.empty)))
  view.append(brain, level, pair, memory, review)
  return view
}

async function renderMemory(): Promise<void> {
  const host = document.querySelector('#memory-sec .memory-list')
  if (!host) return
  const entries = await api.memory().catch(() => [] as MemoryEntry[])
  const groups = memoryGroups(entries, t)
  if (groups.length === 0) {
    host.replaceChildren(el('div', 'draft-status', t.memory.empty))
    return
  }
  host.replaceChildren(
    ...groups.map((g) => {
      const box = el('div', 'memory-group')
      box.append(el('div', 'memory-kind', g.title))
      for (const row of g.rows) {
        const card = el('div', 'draft memory-row')
        const head = el('div', 'draft-head', el('div', 'draft-name', row.what))
        if (row.badge) head.append(el('span', 'draft-marker', row.badge))
        const remove = el('button', 'btn-ghost sm', t.memory.remove)
        remove.type = 'button'
        remove.addEventListener('click', () => {
          void api.forgetMemory(row.id).then(() => renderMemory())
        })
        card.append(
          head,
          el('div', 'draft-learned', row.value),
          el('div', 'draft-host', row.meta),
          el('div', 'draft-actions', remove),
        )
        box.append(card)
      }
      return box
    }),
  )
}

function renderMe(level?: AutonomyLevel): void {
  if (level) currentLevel = level
  const center = $('center')
  center.className = 'center-view'
  center.replaceChildren(meView())
  void renderBrains()
  void renderPairing()
  void renderMemory().then(() => {
    if (smokeView === 'memory') document.getElementById('memory-sec')?.scrollIntoView()
  })
  void drafts.setOpen(true).then(() => renderDrafts())
}

/** Fill the AI choices: one row per option with its state; the in-use one is marked, a ready one is one click away. */
async function renderBrains(note?: string): Promise<void> {
  const host = document.querySelector('#brain-sec .brain-opts')
  if (!host) return
  const screen = await api.brains().catch(() => undefined)
  if (!screen) return
  const rows = screen.options.map((o) => {
    const on = o.id === screen.current
    const row = el('div', `level-opt brain-opt${on ? ' on' : ''}${o.state === 'ready' ? '' : ' off'}`)
    const name = el('div', 'lo-name', t.brain.names[o.id])
    if (o.experimental) name.append(' ', el('span', 'pill', t.brain.experimental))
    const text = el('div', 'grow', name, el('div', 'lo-desc', t.brain.about[o.id]))
    text.append(el('div', `lo-desc brain-state ${o.state}`, on ? t.brain.inUse : t.brain.states[o.state]))
    row.append(text)
    if (on) row.append(icon('check', 'i lo-mark'))
    else if (o.state === 'ready') {
      const use = el('button', 'btn sm', t.brain.use)
      use.type = 'button'
      use.addEventListener('click', () => void chooseBrain(o.id))
      row.append(use)
    }
    // The API path: a key field right on the row. The key goes to the main process (OS keychain), never back.
    if (o.id === 'pi' && !on) {
      const form = el('form', 'brain-key')
      const input = el('input')
      input.type = 'password'
      input.placeholder = t.brain.keyPlaceholder
      input.autocomplete = 'off'
      const save = el('button', 'btn sm', t.brain.keySave)
      save.type = 'submit'
      form.append(input, save)
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        const key = input.value
        input.value = ''
        if (key.trim()) void chooseBrain('pi', key)
      })
      text.append(form, el('div', 'lo-desc', t.brain.keyNote))
    }
    return row
  })
  host.replaceChildren(...rows, ...(note ? [el('div', 'meta brain-note', note)] : []))
}

async function chooseBrain(id: BrainId, apiKey?: string): Promise<void> {
  const r = await api.setBrain(id, apiKey).catch(() => ({ ok: false, error: 'not-ready' as const }))
  await renderBrains(r.ok ? t.brain.switched : t.brain.errors[r.error ?? 'not-ready'])
}

/** Fill the pairing card: the big pairing code, a status row (not connected / connected), and the privacy note. */
async function renderPairing(): Promise<void> {
  const host = document.querySelector('#pair-sec .pair-body')
  if (!host) return
  const info = await api
    .pairing()
    .catch(() => ({ code: '— — —', paired: false }) as Awaited<ReturnType<typeof api.pairing>>)
  const card = el('div', 'pair-card')
  // The QR the phone scans (relay + room + daemon key + code). Shown when a relay is configured; the code below is the
  // fallback. The SVG comes from the main process already rendered, so the renderer only drops it in.
  if (info.qrSvg) {
    const qr = el('div', 'pair-qr')
    qr.innerHTML = info.qrSvg
    card.append(qr, el('div', 'pair-scan', t.pair.scanHint))
  }
  // The second QR for the ALREADY-INSTALLED phone app (v1-compat): a bare base64url PairInvite its scanner reads.
  if (info.legacyQrSvg) {
    const qr = el('div', 'pair-qr pair-qr-legacy')
    qr.innerHTML = info.legacyQrSvg
    card.append(qr, el('div', 'pair-scan', t.pair.legacyScanHint))
  }
  const code = el('div', 'pair-code-row')
  code.append(el('div', 'pair-code-label', t.pair.codeLabel), el('div', 'pair-code mono', info.code))
  const status = el('div', `pair-status ${info.paired ? 'on' : ''}`.trim())
  status.append(el('span', `dot ${info.paired ? 'work' : 'ask'}`))
  status.append(el('span', undefined, info.paired ? t.pair.connected : t.pair.waiting))
  const note = el('div', 'pair-note', icon('shield'), t.pair.hint)
  card.append(code, status, note)
  if (info.recoveryCode) card.append(recoveryCodeBox(info.recoveryCode))
  if (info.paired) card.append(forgetBlock(Boolean(info.osCheck)))
  host.replaceChildren(card)
}

/** The recovery code, shown once after the first pairing (ADR 0065), until the person says it is written down. */
function recoveryCodeBox(code: string): HTMLElement {
  const box = el('div', 'recovery')
  const kept = el('button', 'btn sm', t.forget.codeKept)
  kept.type = 'button'
  kept.addEventListener('click', () => {
    void api.recoveryCodeKept().then(() => box.remove())
  })
  box.append(
    el('div', 'recovery-title', t.forget.codeTitle),
    el('div', 'recovery-code mono', code),
    el('p', 'meta', t.forget.codeBody),
    kept,
  )
  return box
}

/**
 * "Forget this phone" (lost-phone recovery, ADR 0065): a confirm step on this screen, then presence — the computer
 * lock (Touch ID) where there is one, or the recovery code. Only this PC's window offers it.
 */
function forgetBlock(osCheck: boolean): HTMLElement {
  const wrap = el('div', 'forget')
  const open = el('button', 'btn-ghost sm forget-open', t.forget.button)
  open.type = 'button'
  open.addEventListener('click', () => wrap.replaceChildren(sheet()))
  wrap.append(open)

  const sheet = (): HTMLElement => {
    const box = el('div', 'forget-sheet')
    const input = el('input', 'field forget-code')
    input.placeholder = 'XXXX-XXXX-XXXX-XXXX'
    input.autocomplete = 'off'
    input.setAttribute('aria-label', t.forget.codeLabel)
    const result = el('p', 'meta forget-result')
    const run = async (code?: string): Promise<void> => {
      const r = await api.forgetPhone(code).catch(() => ({ ok: false, reason: 'failed' }))
      result.textContent = r.ok ? t.forget.done : t.forget.failed(r.reason ?? '')
      if (r.ok) void renderPairing()
    }
    const withCode = el('button', 'btn-danger sm', t.forget.withCode)
    withCode.type = 'button'
    withCode.addEventListener('click', () => void run(input.value.trim() || undefined))
    const cancel = el('button', 'btn-ghost sm', t.forget.cancel)
    cancel.type = 'button'
    cancel.addEventListener('click', () => wrap.replaceChildren(open))
    const actions = el('div', 'forget-actions')
    if (osCheck) {
      const withOs = el('button', 'btn-danger sm', t.forget.withOs)
      withOs.type = 'button'
      withOs.addEventListener('click', () => void run())
      actions.append(withOs)
    }
    actions.append(withCode, cancel)
    box.append(
      el('div', 'forget-title', t.forget.confirmTitle),
      el('p', 'meta', t.forget.confirmBody),
      el('label', 'forget-label', t.forget.codeLabel),
      input,
      actions,
      result,
    )
    return box
  }
  return wrap
}

function renderDrafts(): void {
  const host = document.querySelector('#review-sec .drafts')
  if (!host) return
  if (drafts.count === 0) {
    host.replaceChildren(el('div', 'draft-status', t.review.empty))
    return
  }
  host.replaceChildren(
    el('div', 'meta', coverageText(drafts.coverage, t)),
    ...drafts.drafts.map((d) => draftCard(d.id, draftRow(d, t))),
  )
}

function draftCard(id: string, row: ReturnType<typeof draftRow>): HTMLElement {
  const card = el('div', 'draft')
  card.append(
    el('div', 'draft-head', el('div', 'draft-name', row.name), el('span', 'draft-marker', row.marker)),
    el('div', 'draft-host', row.host),
    el('div', 'draft-learned', row.learned),
  )
  const approve = el('button', 'btn sm', t.review.approve)
  approve.type = 'button'
  approve.addEventListener('click', () => void act('approve', id))
  const discard = el('button', 'btn-ghost sm', t.review.discard)
  discard.type = 'button'
  discard.addEventListener('click', () => void act('discard', id))
  card.append(el('div', 'draft-actions', approve, discard))
  return card
}

async function act(kind: 'approve' | 'discard', id: string): Promise<void> {
  if (kind === 'approve') await drafts.approve(id)
  else await drafts.discard(id)
  renderDrafts()
}

// ── Right pane: Dool2's screen ─────────────────────────
function seatStrip(pattern: string): HTMLElement {
  const strip = el('div', 'seats')
  for (const ch of pattern) {
    strip.append(el('span', ch === 'x' ? 'x' : ch === 'o' ? 'pick' : ''))
  }
  return strip
}

function workcard(): HTMLElement {
  const card = el('article', 'workcard')
  card.append(
    el(
      'div',
      'workcard-head',
      el('b', undefined, seedScreen.title),
      el('span', undefined, seedScreen.status),
    ),
  )
  // The screen: urlbar + the seeded preview body (swapped for a live frame <img> while watching).
  const screen = el('div', 'screen')
  const url = el('div', 'urlbar', icon('lock'), el('b', undefined, seedScreen.url), el('span', 'grow'))
  url.append(el('span', undefined, t.screenTag))
  const body = el('div', 'screen-body')
  body.id = 'screen-body'
  body.append(
    el(
      'div',
      'screen-top',
      el('div', 'screen-seat', seedScreen.seat),
      el('div', 'screen-price', seedScreen.price),
    ),
    el('div', 'screen-detail meta', seedScreen.detail),
    seatStrip(seedScreen.seats),
  )
  const cursor = el('div', 'screen-cursor')
  const arrow = document.createElementNS(SVG, 'svg')
  arrow.setAttribute('viewBox', '0 0 24 24')
  arrow.innerHTML =
    '<path d="M5 3l14 7-6 2-2 6z" fill="#4cc98f" stroke="#0f2a1d" stroke-width="1.3" stroke-linejoin="round"/>'
  cursor.append(arrow, el('span', 'tag', seedScreen.cursor))
  body.append(cursor)
  const frame = el('img', 'screen-frame')
  frame.id = 'screen-frame'
  frame.alt = ''
  frame.hidden = true
  screen.append(url, body, frame)
  // Progress bar + "before paying I'll ask" (ui.css .workcard-foot).
  const foot = el('div', 'workcard-foot')
  foot.append(
    el('span', 'seg on'),
    el('span', 'seg on'),
    el('span', 'seg half'),
    el('span', 'seg'),
    el('span', 'meta', t.beforePay),
  )
  card.append(screen, foot)
  return card
}

function nextUpList(): HTMLElement {
  const sec = el('div', 'nextup')
  sec.append(el('div', 'over meta', t.nextUp))
  // Live pending approvals first, then the seeded queue.
  for (const p of pending) {
    const grow = el('div', 'grow')
    grow.append(p.label)
    if (p.amountKrw !== undefined) grow.append(' ', el('span', 'mono meta', t.amount(p.amountKrw)))
    sec.append(el('div', 'row', icon('cart'), grow, el('span', 'pill ask', t.awaitingApproval)))
  }
  for (const n of seedNextUp) {
    const grow = el('div', 'grow')
    grow.append(n.title)
    if (n.amount) grow.append(' ', el('span', 'mono meta', n.amount))
    const trailing = n.pill
      ? el('span', 'pill ask', t.awaitingApproval)
      : el('span', 'mono meta', n.time ?? '')
    sec.append(el('div', 'row', icon(n.icon), grow, trailing))
  }
  return sec
}

function buildPanel(): void {
  const head = el('div', 'panel-head')
  const takeOver = el('button', 'btn-ghost sm', t.takeOver)
  takeOver.type = 'button'
  const stop = el('button', 'btn-danger sm', icon('stop'), t.stop)
  stop.type = 'button'
  // The big stop (ADR 0064): the turn, its sub-agents, waiting approvals, hand-offs and sheets, at once.
  stop.addEventListener('click', () => void api.stop())
  head.append(el('h2', undefined, t.screenTitle), takeOver, stop)
  const foot = el('div', 'panel-foot', icon('shield'), t.localFoot)
  const panel = $('panel')
  panel.setAttribute('aria-label', t.screenTitle)
  panel.replaceChildren(head, workcard(), nextUpList(), el('div', 'grow'), foot)
}

function onFrame(dataUrl: string | null): void {
  const body = document.getElementById('screen-body')
  const frame = document.getElementById('screen-frame') as HTMLImageElement | null
  if (!body || !frame) return
  const v = frameView(dataUrl)
  if (v.src) frame.src = v.src
  frame.hidden = !v.showFrame
  body.classList.toggle('hidden', v.showFrame)
}

// ── View switching ─────────────────────────────────────
function setTab(which: Tab): void {
  tab = which
  // Nav highlight + badge.
  const tabsEl = document.querySelector('.side-tabs')
  if (tabsEl) tabsEl.replaceChildren(...TABS.map(navItem))
  const app = $('app')
  app.classList.toggle('panel-open', which === 'talk')
  renderCenter()
}

function renderCenter(): void {
  const center = $('center')
  const composer = $('composer-dock')
  composer.hidden = tab !== 'talk'
  if (tab === 'talk') {
    center.className = 'messages'
    center.replaceChildren(threadEl)
    scrollDown()
  } else if (tab === 'me') {
    renderMe()
  } else {
    center.className = 'center-view'
    center.replaceChildren(comingView())
  }
}

function buildMain(): void {
  const main = $('main')
  const center = el('div', 'messages')
  center.id = 'center'
  const composer = buildComposer()
  composer.id = 'composer-dock'
  main.replaceChildren(buildHead(), center, composer)
}

async function submit(text: string): Promise<void> {
  const message = text.trim()
  if (!message || working) return
  if (tab !== 'talk') setTab('talk')
  const input = $<HTMLInputElement>('ask')
  addUser(message)
  input.value = ''
  working = true
  input.disabled = true
  try {
    await api.send(message)
  } finally {
    working = false
    workRow = undefined
    input.disabled = false
    input.focus()
  }
}

async function main(): Promise<void> {
  const config = await api.config()
  t = appText(config.lang)
  currentLevel = config.level
  pending = await api.pending().catch(() => [])

  buildThread()
  buildSide()
  buildMain()
  buildPanel()
  $('app').classList.add('panel-open')
  wireHandoffInput()
  smokeRun = config.smoke && config.view === 'handoff'
  renderCenter()
  // The smoke run can open a specific tab to screenshot it (DOOL2_SMOKE_VIEW=me opens the pairing screen).
  smokeView = config.view
  if (config.view === 'me' || config.view === 'memory' || config.view === 'forget') setTab('me')

  api.onEvent((event) => {
    if (drafts.noteEvent(event)) {
      if (tab === 'me') void drafts.refresh().then(renderDrafts)
      return
    }
    if (event.type === 'ask') {
      workRow = undefined
      threadEl.append(askCard(event.card))
      scrollDown()
      return
    }
    if (event.type === 'answer') {
      closeAsk(event.cardId, t.ask.answered)
      return
    }
    if (event.type === 'turn_end') for (const id of [...askCards.keys()]) closeAsk(id, t.ask.closed)
    const line = lineFor(event)
    if (line) addLine(line)
  })
  api.onBrowserFrame(onFrame)
  api.onHandoff(onHandoff)
  api.onStopped(onStopped)
  api.onUserMessage((text) => addUser(text))
  if (!config.smoke) void api.watchBrowser(true)

  api.ready(`lang=${config.lang} level=${config.level}`)
}

void main()
