// Phone app: the Dool2 panel (ADR 0082) — what is coming up (routines), what Dool2 noted (the memory ledger), what it
// did lately (background tasks and separate-chat turns) and the approvals waiting. The lists come from the PC (`panel`).
import { h, type IconName, icon, liveDoori } from '../dom.js'
import { lang } from '../lang.js'
import { tSide } from '../locales/side-panel.js'
import { send, st } from './core.js'
import { pendingApprovals, pendingLogins } from './decide.js'
import { openOverlay, render } from './shell.js'

/** When the panel last asked the PC (asked again on open, at most every few seconds). */
let askedAt = 0

/** Ask the PC for the panel's lists (on open, and after a change). */
export function refreshPanel(force = false) {
  if (!force && Date.now() - askedAt < 3_000) return
  askedAt = Date.now()
  // Looking around without a PC: there is nothing behind the lists yet
  if (st.demo) st.panel ??= { upcoming: [], memory: [], activity: [] }
  else void send({ kind: 'panel' })
}

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function agentPanel() {
  refreshPanel()
  const waiting = pendingApprovals().length + pendingLogins().length
  const mood = !st.online || st.pcSilent ? 'sleeping' : waiting ? 'asking' : st.busy ? 'working' : ''
  const segs: [typeof st.agentSeg, IconName, string][] = [
    ['upcoming', 'clock', tSide.segUpcoming],
    ['memory', 'brain', tSide.segMemory],
    ['activity', 'list', tSide.segActivity],
    ['approvals', 'hand', tSide.segApprovals],
  ]
  const seg = h(
    'div',
    { class: 'agent-icons' },
    ...segs.map(([id, ic, label]) => {
      const b = h(
        'button',
        {
          class: st.agentSeg === id ? 'on' : '',
          label,
          onclick: () => {
            st.agentSeg = id
            render()
          },
        },
        h(
          'span',
          { class: 'ic' },
          icon(ic, 'i md'),
          id === 'approvals' && waiting ? h('span', { class: 'badge' }) : undefined,
        ),
        h('span', { class: 'lb', text: label }),
      )
      b.setAttribute('aria-pressed', String(st.agentSeg === id))
      return b
    }),
  )
  const body = h('div', { class: 'agent-body' })
  const row = (tile: Node, title: string, sub?: string, side?: Node, onclick?: () => void) =>
    h(
      onclick ? 'button' : 'div',
      { class: 'act-row', ...(onclick ? { onclick } : {}) },
      tile,
      h(
        'span',
        { class: 'row-text' },
        h('span', { class: 'row-t', text: title }),
        sub ? h('span', { class: 'row-d', text: sub }) : undefined,
      ),
      side,
    )
  const tile = (ic: IconName, tone: string) => h('span', { class: `tile sm ${tone}` }, icon(ic, 'i'))
  const empty = (text: string) => h('p', { class: 'meta seg-empty', text })
  const p = st.panel
  if (st.agentSeg !== 'approvals' && !p)
    body.append(h('p', { class: 'wait' }, h('span', { class: 'spin' }), tSide.receiving))
  else if (st.agentSeg === 'upcoming' && p) {
    for (const r of p.upcoming)
      body.append(
        row(
          tile('clock', r.enabled ? 'blue' : 'violet'),
          r.prompt,
          !r.enabled ? tSide.paused : r.nextRunAt ? tSide.nextAt(when(r.nextRunAt)) : undefined,
        ),
      )
    if (!p.upcoming.length) body.append(empty(tSide.noUpcoming))
  } else if (st.agentSeg === 'memory' && p) {
    for (const m of p.memory)
      body.append(
        row(
          tile('brain', m.ended ? 'violet' : 'mint'),
          m.what,
          [m.value, m.source, m.ended ? tSide.ended : ''].filter(Boolean).join(' · '),
          h(
            'button',
            {
              class: 'fbtn small',
              label: tSide.forget,
              onclick: () => {
                if (!confirm(tSide.confirmForget(m.what))) return
                st.panel = st.panel && { ...st.panel, memory: st.panel.memory.filter((x) => x.id !== m.id) }
                render()
                void send({ kind: 'memory-remove', id: m.id })
              },
            },
            icon('trash'),
          ),
        ),
      )
    if (!p.memory.length) body.append(empty(tSide.noMemory))
  } else if (st.agentSeg === 'activity' && p) {
    for (const a of p.activity) {
      const status =
        a.status === 'running'
          ? tSide.running
          : a.status === 'error'
            ? tSide.failed
            : a.status === 'aborted'
              ? tSide.stopped
              : when(a.endedAt ?? a.startedAt)
      // A background task (its id starts with "bg") can be stopped from here
      const stop =
        a.status === 'running' && a.id.startsWith('bg')
          ? h(
              'button',
              {
                class: 'btn small',
                onclick: () => {
                  void send({ kind: 'task', id: a.id, action: 'stop' })
                },
              },
              tSide.stopTask,
            )
          : h('span', { class: 'meta', text: status })
      body.append(
        row(
          tile(
            a.status === 'done' ? 'check' : a.status === 'running' ? 'clock' : 'close',
            a.status === 'done' ? 'blue' : 'violet',
          ),
          a.title,
          a.summary,
          stop,
        ),
      )
    }
    if (!p.activity.length) body.append(empty(tSide.nothingDone))
  } else {
    for (const a of pendingApprovals())
      body.append(
        row(
          tile('card', 'amber'),
          [a.summary ?? a.what, a.amount].filter(Boolean).join(' · '),
          a.where,
          h('span', { class: 'meta', text: tSide.waiting }),
          () => openOverlay({ kind: 'approval', id: a.id }),
        ),
      )
    for (const l of pendingLogins())
      body.append(
        row(tile('lock', 'amber'), l.site, undefined, h('span', { class: 'meta', text: tSide.waiting }), () =>
          openOverlay({ kind: 'login', id: l.id }),
        ),
      )
    const history = [...st.approvals.values()]
      .filter((a) => a.status !== 'pending' || st.decided.has(a.id))
      .slice(-10)
      .reverse()
    for (const a of history)
      body.append(
        row(
          tile(a.status === 'rejected' ? 'close' : 'check', 'mint'),
          [a.summary ?? a.what, a.amount].filter(Boolean).join(' · '),
          a.status === 'rejected' ? tSide.rejected : a.status === 'expired' ? tSide.expired : tSide.approved,
        ),
      )
    if (!pendingApprovals().length && !pendingLogins().length && !history.length)
      body.append(empty(tSide.noApprovals))
  }
  const where = st.saved?.pcName ?? tSide.myPc
  return h(
    'section',
    { class: 'agent-panel rise' },
    h(
      'div',
      { class: 'panel-head' },
      h(
        'button',
        { class: 'fbtn', label: tSide.close, onclick: () => openOverlay(undefined) },
        icon('close'),
      ),
    ),
    h('div', { class: 'agent-big' }, liveDoori('agent', mood, 136)),
    h('h2', { class: 'agent-name', text: st.busy ? tSide.nameWorking : tSide.name }),
    h(
      'p',
      { class: 'agent-where' },
      h('span', { class: st.online ? 'dot work' : 'dot' }),
      st.online
        ? tSide.onPc(where, st.busy ? (st.steps.at(-1) ?? tSide.working) : tSide.resting)
        : tSide.connectingPc(where),
    ),
    seg,
    body,
  )
}
