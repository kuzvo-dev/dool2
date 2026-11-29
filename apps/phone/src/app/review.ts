// What store review needs from the phone app:
// - Looking around without a PC: a pretend PC inside the app answers through the same messages a real PC sends, so
//   every screen (chat, approval card, settings) is the real one. Nothing is saved; reopening the app ends it
// - The AI consent screen, once, before the first use: what goes where (Apple 5.1.2, Google user data)
// - Reporting an AI answer to the Dool2 team (Google AI-generated content policy)

import { CapacitorHttp } from '@capacitor/core'
import type {
  AnswerReportReason,
  ApprovalView,
  AskCardWire,
  ConversationState,
  LifeState,
  PcToPhone,
  PhoneToPc,
  StepDetail,
  StoredMessage,
  WorkRecordMessage,
} from '@dool2/protocol'
import { generateDevice } from '@dool2/protocol/e2e'
import { codeHandLabel } from '@dool2/protocol/rich'
import { h } from '../dom.js'
import { lang } from '../lang.js'
import { DEMO_ASK, DEMO_ORDER, DEMO_PARCEL, demoSteps, tReview } from '../locales/review.js'
import { isNative } from '../native.js'
import { APP_VERSION, demoHook, st } from './core.js'
import { handle } from './link.js'
import { openOverlay, render, toast } from './shell.js'

// ── AI consent ──

const CONSENT = 'dool2-ai-consent'
export const consented = () => localStorage.getItem(CONSENT) === '1'

export function consentView() {
  return h(
    'section',
    { class: 'center-page consent-page' },
    h('h1', { class: 'display-s', text: tReview.consentTitle }),
    h(
      'ol',
      { class: 'steps' },
      h('li', { text: tReview.consentBody1 }),
      h('li', { text: tReview.consentBody2 }),
      h('li', { text: tReview.consentBody3 }),
    ),
    h('button', {
      class: 'btn lg',
      text: tReview.consentAgree,
      onclick: () => {
        localStorage.setItem(CONSENT, '1')
        render()
      },
    }),
  )
}

// ── Reporting an AI answer ──

export function reportAnswerSheet(id: string) {
  const m = st.conv.find((x) => x.id === id)
  const sheet = h('section', { class: 'sheet float app-sheet rise msg-sheet' })
  if (!m) return sheet
  const note = h('textarea', { class: 'field report-note' })
  note.rows = 2
  note.maxLength = 300
  note.placeholder = tReview.reportNotePh
  const pick = (reason: AnswerReportReason, label: string) =>
    h('button', {
      class: 'set-row',
      onclick: () => {
        const extra = note.value.trim().slice(0, 300)
        openOverlay(undefined)
        if (st.demo) return toast(tReview.reportSent('DEMO'))
        void sendAnswerReport(reason, m.text, extra).then((r) =>
          toast(r.ok ? tReview.reportSent(r.id) : tReview.reportFailed()),
        )
      },
      text: label,
    })
  sheet.append(
    h('h2', { class: 'title-s', text: tReview.reportTitle }),
    // The note first: picking a reason sends right away
    note,
    pick('harmful', tReview.reportHarmful),
    pick('wrong', tReview.reportWrong),
    pick('other', tReview.reportOther),
    h('p', { class: 'meta', text: tReview.reportWhatGoes }),
  )
  return sheet
}

/** Where an AI answer report goes: the Dool2 team's report inbox (the same one the PC app reports to) */
export const REPORT_URL = 'https://dool2.com/api/report'

/**
 * The report body: a marker the Dool2 team filters on, the reason and the person's note, then the answer (cut so the
 * whole fits the 2,000 characters the receiver keeps). Nothing else from the chat goes with it.
 */
export function answerReportText(reason: AnswerReportReason, answer: string, note?: string): string {
  const head = `[AI answer report] reason: ${reason}${note ? ` · note: ${note}` : ''}`
  return `${head}\n---\n${answer.slice(0, 1_990 - head.length)}`
}

/**
 * Report an AI answer straight from the phone (Google AI-generated content policy). The v2 PC has no report channel,
 * so the app posts it itself, only when the person picks a reason. The store app uses the native HTTP client (the
 * receiver does not answer cross-origin requests from the app's web view); the web build uses fetch.
 */
async function sendAnswerReport(
  reason: AnswerReportReason,
  answer: string,
  note: string,
): Promise<{ ok: boolean; id?: string }> {
  const body = {
    text: answerReportText(reason, answer, note || undefined),
    app: { version: APP_VERSION, platform: isNative() ? 'android' : 'web', arch: '', os: '' },
    agents: [],
    extension: { connected: false },
    logs: [],
  }
  try {
    if (isNative()) {
      const r = await CapacitorHttp.post({
        url: REPORT_URL,
        headers: { 'content-type': 'application/json' },
        data: body,
        connectTimeout: 20_000,
        readTimeout: 20_000,
      })
      const j = (typeof r.data === 'string' ? JSON.parse(r.data) : r.data) as { ok?: boolean; id?: string }
      return r.status < 300 && j?.ok ? { ok: true, ...(j.id ? { id: j.id } : {}) } : { ok: false }
    }
    const r = await fetch(REPORT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; id?: string }
    return r.ok && j.ok ? { ok: true, ...(j.id ? { id: j.id } : {}) } : { ok: false }
  } catch {
    return { ok: false }
  }
}

// ── Looking around without a PC ──

let seq = 0
const now = () => new Date().toISOString()
const msgs: StoredMessage[] = []
const approvals: ApprovalView[] = []

const say = (role: StoredMessage['role'], text: string) =>
  msgs.push({ id: `demo-${++seq}`, threadId: 'demo', role, text, createdAt: now() })

function conv(busy = false): PcToPhone {
  const state: ConversationState = { messages: [...msgs], busy, queued: [], hasMore: false, tasks: [] }
  return { kind: 'conversation', state }
}

function pcState(): PcToPhone {
  return {
    kind: 'state',
    pcName: tReview.demoPc,
    agents: [],
    extension: false,
    threads: [],
    approvals: [...approvals],
  }
}

/** A card that asks the person (ADR 0063): a question, a permission and a draft to confirm, on one card */
function demoAskCard(): AskCardWire {
  const t = tReview
  return {
    id: `demo-ask${++seq}`,
    createdAt: Date.now(),
    items: [
      {
        id: 'q1',
        kind: 'question',
        text: t.demoTrainAsk,
        options: ['08:00', '10:30', '13:00'],
        allowOther: false,
      },
      { id: 'q2', kind: 'scope', text: t.demoCardAsk, scope: t.demoCardScope },
      {
        id: 'q3',
        kind: 'confirm',
        text: t.demoMsgAsk,
        draft: { kind: 'message', to: t.demoMsgTo, body: t.demoMsgBody },
      },
    ],
  }
}

function orderApproval(): ApprovalView {
  const t = Date.now()
  return {
    id: `demo-a${++seq}`,
    tabId: 1,
    ref: 'demo',
    role: 'button',
    label: tReview.demoPayLabel,
    url: 'https://shop.example/pay',
    kind: 'money',
    reason: 'demo',
    what: tReview.demoOrderWhat,
    where: tReview.demoShop,
    amount: tReview.demoAmount,
    status: 'pending',
    createdAt: new Date(t).toISOString(),
    expiresAt: new Date(t + 10 * 60_000).toISOString(),
  }
}

interface DemoStep {
  say: string
  /** What the `code` hand would run: the step's label and host come from it, as on a real v2 PC (codeHandLabel) */
  code: string
  detail: StepDetail[]
}

function parcelSteps(): DemoStep[] {
  const t = demoSteps
  return [
    {
      say: t.parcel1,
      code: "await page.goto('https://parcel.example/track')",
      detail: [{ k: 'url', v: 'parcel.example' }],
    },
    {
      say: t.parcel2,
      code: "await page.click('e3')",
      detail: [
        { k: 'field', v: t.parcelField },
        { k: 'press', v: t.parcelPress },
      ],
    },
    { say: '', code: 'await page.snapshot()', detail: [{ k: 'page', v: t.parcelPage }] },
  ]
}

function orderSteps(): DemoStep[] {
  const t = demoSteps
  return [
    {
      say: t.order1,
      code: "await page.goto('https://shop.example/search?q=apple')",
      detail: [{ k: 'url', v: 'shop.example' }],
    },
    { say: t.order2, code: "await page.click('e8')", detail: [{ k: 'press', v: t.orderPress }] },
    { say: t.order3, code: "await page.click('e12')", detail: [{ k: 'press', v: t.orderCart }] },
  ]
}

/** Sends the steps one by one like a real turn, then returns the turn's work record */
async function playWork(steps: DemoStep[]): Promise<WorkRecordMessage | undefined> {
  const from = Date.now()
  const at: number[] = []
  for (const s of steps) {
    await new Promise((r) => setTimeout(r, 1300))
    at.push(Date.now())
    if (s.say)
      await handle({
        kind: 'stream',
        threadId: 'demo',
        event: { type: 'agent', event: { type: 'text', delta: s.say } },
      } as PcToPhone)
    const { label } = codeHandLabel(s.code, lang)
    await handle({
      kind: 'stream',
      threadId: 'demo',
      event: {
        type: 'agent',
        event: { type: 'tool', name: 'code', input: {}, title: label, detail: s.detail },
      },
    } as PcToPhone)
    render()
  }
  await new Promise((r) => setTimeout(r, steps.length ? 1300 : 900))
  if (!steps.length) return undefined
  const end = Date.now()
  const host = (u: unknown) => {
    try {
      return new URL(String(u)).host
    } catch {
      return undefined
    }
  }
  let place: string | undefined
  return {
    kind: 'work',
    steps: steps.map((s, i) => {
      place = host(/'(https:[^']+)'/.exec(s.code)?.[1]) ?? place
      const act = s.code.includes('page.goto')
        ? demoSteps.actOpen
        : s.code.includes('page.snapshot')
          ? demoSteps.actRead
          : demoSteps.actPress
      return {
        text: s.say || act,
        act,
        ...(place ? { place } : {}),
        ms: (at[i + 1] ?? end) - (at[i] ?? from),
        detail: s.detail,
      }
    }),
    count: steps.length,
    ms: end - from,
    ...(place ? { host: place } : {}),
  }
}

/** The demo's Feed, Goals and Library (ADR 0081): sample data only, no real company names */
let demoRoutineOn = true
function demoLife(act?: Extract<PhoneToPc, { kind: 'life-action' }>): LifeState {
  if (act?.action === 'routine-toggle') demoRoutineOn = act.on
  const now = Date.now()
  const iso = (ago: number) => new Date(now - ago).toISOString()
  return {
    routines: [
      {
        id: 'demo-r1',
        title: tReview.demoRoutine,
        prompt: tReview.demoRoutine,
        schedule: { kind: 'daily', time: '08:00' },
        enabled: demoRoutineOn,
        createdAt: iso(7 * 86_400_000),
        target: 'feed',
      },
    ],
    library: [
      {
        id: 'demo-l1',
        kind: 'note',
        title: tReview.demoNote,
        body: tReview.demoNoteBody,
        savedAt: iso(3_600_000),
      },
    ],
    libraryCount: { made: 1, files: 0 },
    memory: [],
    feed: [
      {
        id: 'demo-f1',
        kind: 'suggest',
        title: tReview.demoFeedParcel,
        body: tReview.demoFeedParcelBody,
        at: iso(600_000),
      },
      { id: 'demo-f2', kind: 'done', title: tReview.demoFeedDone, at: iso(86_400_000) },
    ],
    feedDays: [...new Array<number>(58).fill(0), 1, 0],
  }
}

/** The pretend PC: answers a few kinds of message the way a real PC would */
function reply(body: PhoneToPc) {
  const later = (f: () => void, ms = 900) => setTimeout(() => void Promise.resolve(f()).then(render), ms)
  switch (body.kind) {
    case 'hello':
    case 'conversation':
      void handle(pcState())
        .then(() => handle(conv()))
        .then(render)
      return
    case 'ask': {
      say('user', body.text)
      void handle(conv(true)).then(render)
      if (DEMO_ASK.test(body.text)) {
        later(async () => {
          await handle({ kind: 'ask-cards', cards: [demoAskCard()] })
        }, 1200)
        return
      }
      const parcel = DEMO_PARCEL.test(body.text)
      const order = !parcel && DEMO_ORDER.test(body.text)
      // The real screens show work as it happens: the pretend PC sends the same step events a real one does
      void playWork(parcel ? parcelSteps() : order ? orderSteps() : []).then(async (rec) => {
        if (rec) say('tool', JSON.stringify(rec))
        if (parcel) say('assistant', tReview.demoParcel)
        else if (order) {
          say('assistant', tReview.demoOrder)
          const a = orderApproval()
          approvals.push(a)
          await handle({ kind: 'approval', approval: a })
          await handle(pcState())
          // Opened at once, the way tapping its notification does
          openOverlay({ kind: 'approval', id: a.id })
        } else say('assistant', tReview.demoGeneric)
        await handle({ kind: 'stream', threadId: 'demo', event: { type: 'end' } } as PcToPhone)
        await handle(conv())
        render()
      })
      return
    }
    case 'card-answer':
      later(async () => {
        say('assistant', tReview.demoAnswered)
        await handle({ kind: 'ask-cards', cards: [] })
        await handle({ kind: 'stream', threadId: 'demo', event: { type: 'end' } } as PcToPhone)
        await handle(conv())
      }, 600)
      return
    case 'life':
    case 'life-action':
      later(
        () => handle({ kind: 'life', state: demoLife(body.kind === 'life-action' ? body : undefined) }),
        300,
      )
      return
    case 'profile-get':
      later(() => handle({ kind: 'profile', have: {}, missing: [], payChoices: {} }), 300)
      return
    case 'vault-get':
      later(() => handle({ kind: 'vault', entries: [] }), 300)
      return
    case 'decide': {
      const a = approvals.find((x) => x.id === body.id)
      if (a) a.status = body.decision === 'approve' ? 'approved' : 'rejected'
      later(async () => {
        await handle({ kind: 'decided', id: body.id, ok: true, message: tReview.demoApproved })
        await handle(pcState())
        if (body.decision === 'approve') {
          say('assistant', tReview.demoApproved)
          await handle(conv())
        }
      }, 500)
      return
    }
    default:
      return
  }
}

export async function startDemo() {
  const keys = await generateDevice(false)
  msgs.length = 0
  approvals.length = 0
  say('assistant', tReview.demoHello)
  st.demo = true
  st.online = true
  st.saved = { pcId: 'demo', pcBoxPub: '', pcName: tReview.demoPc, keys, paired: true, seq: 0 }
  demoHook.send = reply
  st.screen = { name: 'app' }
  await handle(pcState())
  await handle(conv())
  render()
}

/** The bar on top while in the demo; leaving reloads the app, which starts from the intro again (nothing was saved) */
export function demoBar(): HTMLElement | undefined {
  if (!st.demo) return undefined
  return h(
    'div',
    { class: 'demo-bar' },
    h('span', { text: tReview.demoBar }),
    h('button', { class: 'btn-link', text: tReview.demoExit, onclick: () => location.reload() }),
  )
}
