// The phone app (v2). It fills the phone frame (index.html) with the shared design-system parts (@dool2/ui) and drives
// the phone side of the approval loop through a PhoneController (lib/controller.ts):
//
//   - Pair screen  (?screen=pair): enter the PC address + connect code, pairDevice over DaemonHttpClient (POST /pair,
//                                  PUBLIC key only). On success it shows "connected".
//   - Home         : the Dool2 character + a status line (a "waiting for approval" dot when a card is pending, idle else).
//   - Hand-off     : a tab Dool2 handed to the person (a CAPTCHA or an identity check, ADR 0056) shows as a "do this
//                    yourself" card; "Open the screen" shows that PC tab live, taps/typing/keys/scrolls go into it,
//                    and "Done" gives it back so Dool2 carries on. ?screen=handoff shows a demo still (smoke).
//   - Approval sheet: the pending card as a bottom sheet (matches docs/design/screens/m-approve-light.png) — the
//                     amount headline, the detail rows, a black Face-ID primary that SIGNS the card's hash with the
//                     device key and POSTs /approve, a decline that dismisses without signing, and a do-it-myself
//                     hand-off. Then it reflects the "approved" outcome. All copy comes from the locale files.
//
// Offline/demo mode (the default, and what the smoke captures) seeds a GENERIC pending card so the whole screen renders
// with no live daemon. The device key lives in a WebCrypto keystore and never leaves it; only the public key, a
// signature and the bearer token ever cross the wire. No secret (card number, password) is ever in the card.

import { type AskCard, AskPicks } from '@dool2/core'
import { type Lang, resolveLang } from '@dool2/i18n'
import { offerFromHash } from '@dool2/protocol/pair-rpc'
import type { CardView } from '../lib/card.js'
import { cardView } from '../lib/card.js'
import { PhoneController, type PhoneState } from '../lib/controller.js'
import { LazyKeyStore } from '../lib/webcrypto.js'
import { type Text, text } from './locales/app.js'
import { demoAskCard, demoCard, demoHandoff } from './locales/demo.js'

const SVGNS = 'http://www.w3.org/2000/svg'
const app = document.getElementById('app') as HTMLDivElement

// ── Small DOM helpers ───────────────────────────────────────────────────────
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  for (const k of kids) node.append(k)
  return node
}

/** A line icon on the @dool2/ui 24 grid (svg.i). `d` is one or more path commands. */
function icon(d: string, size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVGNS, 'svg')
  svg.setAttribute('class', 'i')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.width = `${size}px`
  svg.style.height = `${size}px`
  const path = document.createElementNS(SVGNS, 'path')
  path.setAttribute('d', d)
  svg.append(path)
  return svg
}

const ICON = {
  menu: 'M4 8h16M4 16h10',
  pc: 'M3 5h18v11H3zM2 20h20',
  faceId:
    'M7 3H5a2 2 0 0 0-2 2v2M17 3h2a2 2 0 0 1 2 2v2M7 21H5a2 2 0 0 1-2-2v-2M17 21h2a2 2 0 0 0 2-2v-2M9 9v1M15 9v1M12 9v4h-1M9.5 16a3.5 3.5 0 0 0 5 0',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
  back: 'M15 5l-7 7 7 7',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
} as const

/** The pre-rendered Dool2 character (webp) for a mood. `asking` carries the butter "?" badge, matching the design. */
function dooriImg(mood: 'idle' | 'asking' | 'done', cls: string, alt: string): HTMLImageElement {
  const img = el('img', cls)
  img.src = `doori/${mood}.webp`
  img.alt = alt
  return img
}

function iconButton(d: string, label: string, cls = ''): HTMLButtonElement {
  const b = el('button', `icon-btn lg ${cls}`.trim())
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.append(icon(d))
  return b
}

// ── App wiring ──────────────────────────────────────────────────────────────
const lang: Lang = resolveLang(navigator.languages as string[] | undefined)
const t: Text = text(lang)
document.documentElement.lang = lang
document.title = t.appName

const params = new URLSearchParams(location.search)
const startScreen = params.get('screen')

const controller = new PhoneController({ keystore: new LazyKeyStore() })

controller.subscribe((state) => render(state))

async function boot(): Promise<void> {
  // Scanned the desktop QR? The offer (relay + room + daemon key + code) rides in the URL fragment. Join the relay and
  // pair straight away, then poll for cards — no address or token to type. This is the real-phone path.
  const offer = offerFromHash(location.hash)
  if (offer) {
    renderConnecting()
    const ok = await controller.connectRelay(offer)
    if (ok) {
      await controller.refresh()
      // A tab handed over while the phone is open shows up within a couple of seconds.
      await controller.refreshHandoffs()
      setInterval(() => void controller.refreshHandoffs(), 2_000)
    } else renderRelayError()
    signalReady('relay')
    return
  }
  if (startScreen === 'pair') {
    renderPair()
    return
  }
  if (startScreen === 'stop') {
    controller.showDemoStopped({ turn: true, approvals: 1, handoffs: 0, requests: 0, tasks: 2 })
    signalReady('stop')
    return
  }
  if (startScreen === 'handoff') {
    const demo = demoHandoff(lang)
    controller.showDemoHandoff(demo.handoff, demo.frame)
    signalReady('handoff')
    return
  }
  if (startScreen === 'ask') {
    controller.showDemoAsk(demoAskCard(lang))
    signalReady('ask')
    return
  }
  // Default: offline demo — seed a generic pending card so the approval screen renders with no daemon.
  const card = await demoCard(lang, { pageOnlyRecipient: startScreen === 'recipient' })
  controller.setDemoCard(card)
  controller.showDemo()
  signalReady('demo')
}

/** Tell the smoke harness the first paint is done (parallels the desktop app's dool2:ready). */
function signalReady(summary: string): void {
  const w = window as unknown as { dool2Ready?: (s: string) => void }
  w.dool2Ready?.(summary)
}

// ── Render ──────────────────────────────────────────────────────────────────
function render(state: PhoneState): void {
  if (state.mode === 'live' && !state.card && !state.connected) {
    renderPair()
    return
  }
  if (state.viewing) {
    app.replaceChildren(...remoteView(state.viewing))
    return
  }
  app.replaceChildren(header(state), homeMain(state))
  if (state.card) app.append(scrim(), sheet(state, state.card))
  else if (state.ask) app.append(scrim(), askSheet(state, state.ask))
}

/** A card Dool2 put to the person (ADR 0063), as a bottom sheet: every item, answered together. */
let askPicks: AskPicks | undefined
function askSheet(state: PhoneState, card: AskCard): HTMLElement {
  const section = el('section', 'sheet approve-sheet ask-sheet')
  section.setAttribute('role', 'dialog')
  section.setAttribute('aria-label', t.askTitle(card.items.length))
  if (state.answered) {
    const close = el('button', 'btn lg')
    close.type = 'button'
    close.textContent = t.close
    close.style.width = '100%'
    close.addEventListener('click', () => void controller.closeAsk())
    section.append(
      el(
        'div',
        'sheet-outcome',
        dooriImg('done', 'ph-char', t.name),
        el('h1', undefined, t.askAnswered),
        el('p', undefined, t.askAnsweredBody),
        close,
      ),
    )
    return section
  }
  if (askPicks?.card.id !== card.id) askPicks = new AskPicks(card)
  const picks = askPicks
  const head = el('div', 'sheet-head')
  head.append(dooriImg('asking', 'ph-char', t.name), el('h1', 'sheet-q', t.askTitle(card.items.length)))
  section.append(head)
  const send = el('button', 'btn lg sheet-approve')
  send.type = 'button'
  send.textContent = t.askSend
  const refresh = (): void => {
    send.disabled = state.busy || !picks.complete
  }
  for (const item of card.items) {
    const block = el('div', 'ask-item')
    block.append(
      el(
        'div',
        'sheet-source',
        { scope: t.askKindScope, confirm: t.askKindConfirm, question: t.askKindQuestion }[item.kind],
      ),
      el('div', 'ask-text', item.text),
    )
    if (item.scope) block.append(el('div', 'meta', item.scope))
    if (item.draft) {
      const d = item.draft
      const kv = el('dl', 'kv sheet-kv')
      kv.append(
        el(
          'dt',
          undefined,
          {
            message: t.askDraftMessage,
            email: t.askDraftEmail,
            payment: t.askDraftPayment,
            other: t.askDraftOther,
          }[d.kind],
        ),
        el('dd'),
      )
      if (d.to) kv.append(el('dt', undefined, t.askTo), el('dd', undefined, d.to))
      if (d.subject) kv.append(el('dt', undefined, t.askSubject), el('dd', undefined, d.subject))
      if (d.amountKrw !== undefined)
        kv.append(el('dt', undefined, t.askAmount), el('dd', undefined, t.amount(d.amountKrw)))
      for (const r of d.details ?? []) kv.append(el('dt', undefined, r.key), el('dd', undefined, r.value))
      block.append(kv)
      if (d.body) block.append(el('p', 'ask-body', d.body))
    }
    const chips = el('div', 'chips')
    const chip = (label: string, on: () => void, selected: boolean): HTMLButtonElement => {
      const b = el('button', `chip${selected ? ' on' : ''}`)
      b.type = 'button'
      b.textContent = label
      b.addEventListener('click', () => {
        on()
        for (const c of chips.querySelectorAll('.chip')) c.classList.toggle('on', c === b)
        refresh()
      })
      return b
    }
    const got = picks.get(item.id)
    if (item.kind === 'question') {
      for (const o of item.options ?? [])
        chips.append(chip(o, () => picks.choose(item.id, o), got?.choice === o))
    } else {
      const [yes, no] = item.kind === 'scope' ? [t.askAllow, t.askDeny] : [t.askGo, t.askStop]
      chips.append(
        chip(yes, () => picks.setYes(item.id, true), got?.yes === true),
        chip(no, () => picks.setYes(item.id, false), got?.yes === false),
      )
    }
    block.append(chips)
    const free = item.kind === 'question' ? (item.allowOther ?? !item.options) : item.kind === 'confirm'
    if (free) {
      const input = el('input', 'field ask-input') as HTMLInputElement
      input.placeholder = item.kind === 'confirm' ? t.askFix : t.askOther
      input.value = got?.text ?? ''
      input.addEventListener('input', () => {
        picks.write(item.id, input.value)
        refresh()
      })
      block.append(input)
    }
    section.append(block)
  }
  send.addEventListener('click', () => void controller.answerAsk(picks.answers()))
  refresh()
  const later = el('button', 'btn-ghost lg')
  later.type = 'button'
  later.textContent = t.askLater
  later.addEventListener('click', () => void controller.closeAsk())
  section.append(send, el('div', 'sheet-actions', later))
  if (state.error) section.append(el('p', 'pair-error', t.error(state.error)))
  return section
}

/** The "do this yourself" card for a tab Dool2 handed over: Dool2's words for the step and "Open the screen". */
function handoffCard(handoff: NonNullable<PhoneState['handoff']>): HTMLElement {
  const open = el('button', 'btn lg handoff-open')
  open.type = 'button'
  open.textContent = t.handoffOpen
  open.addEventListener('click', () => void controller.openHandoff(handoff.tabId))
  return el(
    'div',
    'card handoff-card',
    el('div', 'card-label', dooriImg('asking', 'handoff-char', t.name), t.handoffLabel),
    el('p', 'handoff-reason', handoff.reason),
    open,
  )
}

/** The live remote view of a handed-over tab: the picture (tap to press), typing, keys, scroll and Done. */
function remoteView(v: NonNullable<PhoneState['viewing']>): HTMLElement[] {
  const back = iconButton(ICON.back, t.handoffBack)
  back.addEventListener('click', () => void controller.closeHandoff())
  const head = el('header', 'ph-head', back, el('div', 'ph-name handoff-title', t.handoffTitle), el('div'))

  const stage = el('div', 'handoff-stage')
  if (v.frame) {
    const img = el('img', 'handoff-shot')
    img.src = v.frame
    img.alt = t.handoffTitle
    img.addEventListener('click', (e) => {
      const r = img.getBoundingClientRect()
      if (r.width && r.height)
        void controller.tap((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
    })
    stage.append(img)
  } else stage.append(el('p', 'meta handoff-wait', t.handoffWaiting))

  const reason = el('p', 'handoff-reason', v.ended ? t.handoffEnded : v.reason || t.handoffHint)

  const input = el('input', 'field handoff-input')
  input.placeholder = t.handoffTypePlaceholder
  input.autocomplete = 'off'
  const send = el('button', 'btn-ghost handoff-send')
  send.type = 'button'
  send.textContent = t.handoffSend
  const sendText = (): void => {
    const value = input.value
    input.value = ''
    void controller.typeText(value)
  }
  send.addEventListener('click', sendText)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendText()
  })

  const key = (label: string, run: () => void): HTMLButtonElement => {
    const b = el('button', 'chip handoff-key')
    b.type = 'button'
    b.textContent = label
    b.addEventListener('click', run)
    return b
  }
  const keys = el(
    'div',
    'handoff-keys',
    key(t.handoffEnter, () => void controller.key('Enter')),
    key(t.handoffErase, () => void controller.key('Backspace')),
    key(t.handoffUp, () => void controller.scroll(-1)),
    key(t.handoffDown, () => void controller.scroll(1)),
  )

  const done = el('button', 'btn lg handoff-done')
  done.type = 'button'
  done.textContent = v.ended ? t.close : t.handoffDone
  done.addEventListener('click', () => void controller.finishHandoff())

  const tools = el('div', 'handoff-tools', reason, el('div', 'handoff-type', input, send), keys, done)
  if (v.ended) {
    input.disabled = true
    send.disabled = true
    for (const b of keys.querySelectorAll('button')) b.disabled = true
  }
  return [head, stage, tools]
}

function header(state: PhoneState): HTMLElement {
  const waiting = (Boolean(state.card) && !state.outcome) || (Boolean(state.ask) && !state.answered)
  const mood = waiting ? 'asking' : 'idle'
  const statusText = waiting ? t.statusWaiting : state.connected ? t.statusConnected : t.statusIdle

  const status = el('div', 'ph-status')
  const dot = el('span', `dot ${waiting ? 'ask' : 'work'}`)
  status.append(dot, el('span', undefined, statusText))

  const id = el('div', 'ph-id', dooriImg(mood, 'ph-char', t.name), el('div', 'ph-name', t.name), status)

  const pc = iconButton(ICON.pc, t.connectedPc, 'ph-pcbtn')
  if (state.connected) pc.append(el('span', 'dot work ph-pcdot'))

  return el('header', 'ph-head', iconButton(ICON.menu, t.menu), id, pc)
}

/** The big stop (ADR 0064): one button that stops everything Dool2 is doing on the PC, and the line saying what. */
function stopBar(state: PhoneState): HTMLElement {
  const stop = el('button', 'btn-danger lg ph-stop')
  stop.type = 'button'
  stop.textContent = t.stopAll
  stop.addEventListener('click', () => void controller.stop())
  const bar = el('div', 'ph-stopbar')
  if (state.stopped) bar.append(el('p', 'meta ph-stopped', t.stopped(state.stopped)))
  bar.append(stop)
  return bar
}

function homeMain(state: PhoneState): HTMLElement {
  const main = el('main', 'ph-main')
  main.setAttribute('aria-hidden', state.card || state.ask ? 'true' : 'false')
  if (state.connected && !state.card && !state.ask) main.append(stopBar(state))
  if (state.handoff && !state.card && !state.ask) {
    main.append(handoffCard(state.handoff))
    return main
  }
  if (state.card || state.ask) {
    // A faint hint of the conversation behind the sheet, like the design.
    main.append(el('div', 'ph-me', t.threadMe), el('p', 'ph-say', t.threadSay))
  } else {
    const empty = el('div', 'ph-empty')
    empty.append(
      dooriImg('idle', 'ph-char', t.name),
      el('h1', 'title-2', t.homeIdleTitle),
      el('p', 'meta', t.homeIdleBody),
    )
    main.append(empty)
  }
  return main
}

function scrim(): HTMLElement {
  const s = el('div', 'scrim')
  s.setAttribute('aria-hidden', 'true')
  return s
}

function sheet(state: PhoneState, card: Parameters<typeof cardView>[0]): HTMLElement {
  const section = el('section', 'sheet approve-sheet')
  section.setAttribute('role', 'dialog')
  section.setAttribute('aria-label', t.payHeadline(''))
  if (state.outcome) {
    section.append(outcomeView(state))
    return section
  }
  const view = cardView(card)

  // Head: character + source + amount headline.
  const head = el('div', 'sheet-head')
  const col = el('div')
  col.style.flex = '1'
  const sourceName = view.source ?? view.where ?? ''
  col.append(el('div', 'sheet-source', t.approveSource(sourceName)), el('h1', 'sheet-q', headline(view)))
  head.append(dooriImg('asking', 'ph-char', t.name), col)

  // Detail rows.
  const kv = el('dl', 'kv sheet-kv')
  for (const row of view.rows) {
    kv.append(el('dt', undefined, row.key), el('dd', undefined, row.value))
  }
  if (view.recipient !== undefined)
    kv.append(el('dt', undefined, t.recipientKey), el('dd', undefined, view.recipient))
  // A recipient only the page named: the line a page-hidden instruction cannot hide (ADR 0060).
  // Several recipients only the page named: all are listed above, and the line says to check which one (ADR 0072).
  const warn = view.pageOnlyRecipient
    ? el('p', 'sheet-warn', view.severalRecipients ? t.severalRecipients : t.pageOnlyRecipient)
    : undefined

  // Primary: Face ID approve (black, heaviest). Secondary: do-it-myself + decline. Then the privacy note.
  const approve = el('button', 'btn lg sheet-approve')
  approve.type = 'button'
  approve.append(icon(ICON.faceId, 22), document.createTextNode(state.busy ? t.signing : t.approve))
  approve.disabled = state.busy
  approve.addEventListener('click', () => void controller.approve())

  const mine = el('button', 'btn-ghost lg')
  mine.type = 'button'
  mine.textContent = t.doMyself
  mine.addEventListener('click', () => controller.handOff())

  const reject = el('button', 'btn-danger lg')
  reject.type = 'button'
  reject.textContent = t.reject
  reject.addEventListener('click', () => controller.reject())

  const actions = el('div', 'sheet-actions', mine, reject)

  const note = el('div', 'sheet-note', icon(ICON.shield, 14), document.createTextNode(t.privacyNote))

  section.append(head, kv, ...(warn ? [warn] : []), approve, actions, note)
  if (state.error) section.append(el('p', 'pair-error', t.error(state.error)))
  return section
}

function headline(view: CardView): string {
  if (view.tier === 'pay' && view.amountKrw !== undefined) return t.payHeadline(t.amount(view.amountKrw))
  return t.askHeadline(view.label)
}

function outcomeView(state: PhoneState): HTMLElement {
  const wrap = el('div', 'sheet-outcome')
  const map = {
    approved: { mood: 'done' as const, title: t.approved, body: t.approvedBody },
    rejected: { mood: 'idle' as const, title: t.rejected, body: t.rejectedBody },
    'handed-off': { mood: 'idle' as const, title: t.handedOff, body: t.handedOffBody },
  }
  const o = map[state.outcome ?? 'approved']
  const close = el('button', 'btn lg')
  close.type = 'button'
  close.textContent = t.close
  close.style.width = '100%'
  close.style.marginTop = '8px'
  close.addEventListener('click', () => controller.dismiss())
  wrap.append(
    dooriImg(o.mood, 'ph-char', t.name),
    el('h1', undefined, o.title),
    el('p', undefined, o.body),
    close,
  )
  return wrap
}

// ── Relay connect (from a scanned QR) ─────────────────────────────────────────
/** A brief "connecting over the relay…" screen while the QR offer is paired. */
function renderConnecting(): void {
  const wrap = el('div', 'pair')
  wrap.append(
    el('h1', 'title-2', t.pairTitle),
    el('p', 'pair-intro', t.pairConnecting),
    dooriImg('idle', 'ph-char', t.name),
  )
  app.replaceChildren(el('header', 'ph-head', spacer(), pairTitleId(), spacer()), wrap)
}

/** Relay pairing failed (bad/expired code, or the relay is unreachable): show why, with the manual pair as a fallback. */
function renderRelayError(): void {
  const wrap = el('div', 'pair')
  const error = el('p', 'pair-error')
  error.textContent = t.pairFailed(controller.state.error ?? 'unknown')
  const manual = el('button', 'btn pair-connect')
  manual.type = 'button'
  manual.textContent = t.pairConnect
  manual.addEventListener('click', () => renderPair())
  wrap.append(el('h1', 'title-2', t.pairTitle), error, manual)
  app.replaceChildren(el('header', 'ph-head', spacer(), pairTitleId(), spacer()), wrap)
}

// ── Pairing screen ──────────────────────────────────────────────────────────
function renderPair(): void {
  const form = el('div', 'pair')

  const field = (
    id: string,
    label: string,
    hint: string,
    placeholder: string,
    value = '',
  ): { wrap: HTMLElement; input: HTMLInputElement } => {
    const input = el('input', 'field')
    input.id = id
    input.placeholder = placeholder
    input.value = value
    input.autocomplete = 'off'
    const lab = el('label', undefined, label)
    lab.htmlFor = id
    const wrap = el('div', 'pair-field', lab, input, el('div', 'hint', hint))
    return { wrap, input }
  }

  const url = field('pair-url', t.pairUrlLabel, t.pairUrlHint, 'http://127.0.0.1:53219')
  const code = field('pair-code', t.pairCodeLabel, t.pairCodeHint, '000000')
  const name = field('pair-name', t.pairNameLabel, '', t.pairNamePlaceholder)

  const connect = el('button', 'btn pair-connect')
  connect.type = 'button'
  connect.textContent = t.pairConnect

  const error = el('p', 'pair-error')
  error.hidden = true

  connect.addEventListener('click', () => {
    connect.disabled = true
    connect.textContent = t.pairConnecting
    error.hidden = true
    void controller
      .connect({
        baseUrl: url.input.value.trim(),
        token: code.input.value.trim(),
        label: name.input.value.trim() || undefined,
      })
      .then((ok) => {
        if (ok) {
          void controller.refresh()
          return
        }
        connect.disabled = false
        connect.textContent = t.pairConnect
        error.hidden = false
        error.textContent = t.pairFailed(controller.state.error ?? 'unknown')
      })
  })

  const note = el('div', 'pair-note', icon(ICON.shield, 14), document.createTextNode(t.pairKeyNote))

  form.append(
    el('h1', 'title-2', t.pairTitle),
    el('p', 'pair-intro', t.pairIntro),
    url.wrap,
    code.wrap,
    name.wrap,
    connect,
    error,
    note,
  )
  app.replaceChildren(el('header', 'ph-head', spacer(), pairTitleId(), spacer()), form)
  signalReady('pair')
}

function spacer(): HTMLElement {
  return el('div')
}
function pairTitleId(): HTMLElement {
  const id = el('div', 'ph-id')
  id.append(dooriImg('idle', 'ph-char', t.name), el('div', 'ph-name', t.name))
  return id
}

void boot()
