// Phone app: cards attached to a reply (products, stays, restaurants), made images, connect and login cards in the chat
import type { ConnectRecordMessage, LoginRecordMessage } from '@dool2/protocol'
import { josa } from '@dool2/protocol/rich'
import { h, icon, withLogo } from '../dom.js'
import { mdCred } from '../locales/main-d-cred.js'
import { ENTER_SUFFIX, PICK_LABEL, SUBJECT_JOSA } from '../region/kr/main-c-labels.js'
import { cardIdFor, connectFor, hostOf } from './approval-cards.js'
import { loginFor } from './chat.js'
import { mCards, st } from './core.js'
import { startLook } from './login-sheets.js'
import { openOverlay } from './shell.js'
import {
  connectFailCard,
  connectHow,
  connectPeek,
  connectStepList,
  connectWaiting,
  openRemote,
  pickChoices,
} from './work.js'

// Result blocks may ask for a photo by address. The v2 PC has no photo relay for the phone, and the phone does not
// fetch outside servers itself, so blocks show without the picture.
export function thumbOf(_url: string): Promise<string | undefined> {
  return Promise.resolve(undefined)
}

export function connectInline(rec: ConnectRecordMessage, live = true): HTMLElement {
  const it = connectFor(rec)
  // If the service list has not arrived yet (app just opened), quietly hold the spot and redraw when it does
  if (!it && !st.services)
    return h('p', { class: 'done-line connect-line' }, icon('link'), mCards.connectCard)
  if (!it) return h('p', { class: 'done-line' }, icon('link'), mCards.connectNotFound(rec.service))
  const c = it.card
  const mark = (big = false) =>
    withLogo(
      h('span', {
        class: big ? 'svc-mark' : 'svc-mark sm',
        text: /^\d+/.exec(c.name)?.[0] ?? [...c.name][0] ?? '',
      }),
      c.id,
    )
  // Connecting again (switching the account) shows the work and the question, not the old "connected" line: tapping an
  // account showed only a toast while the card said "connected" (11-26)
  const busy = st.connecting.has(c.id)
  // Which account it is, when Dool2 read it on the service's page (ADR 0041)
  if (!busy && it.connectedAt)
    return h(
      'p',
      { class: 'done-line connect-line' },
      mark(),
      it.signedInAs ? mCards.isConnectedAs(c.name, it.signedInAs) : mCards.isConnected(c.name),
    )
  if (!live) return h('p', { class: 'done-line connect-line' }, mark(), mCards.cardOf(c.name))
  // Official integrations (Gmail and so on) log in through the PC's browser until they are ready: same card as a browser connection
  const browser = c.how === 'browser' || c.how === 'official'
  // When waiting for an account or code: show what is needed and an enter button (not just a spinner)
  const fail = busy ? undefined : st.connectFails.get(c.id)
  if (fail) return connectFailCard(c, fail, mark(true))
  const wait = busy ? connectWaiting(c.id) : undefined
  if (wait?.kind === 'confirm') {
    // Approval in a phone app: nothing to enter, and Dool2 carries on by itself once tapped
    const step = st.connectSteps.get(c.id)?.at(-1)?.text ?? mCards.tapConfirmOnPhone
    return h(
      'div',
      { class: 'card approve-card connect-card ask' },
      h(
        'div',
        { class: 'approve-head' },
        mark(true),
        h('div', {}, h('strong', { text: step }), h('span', { class: 'meta', text: wait.detail ?? '' })),
        h('span', { class: 'spin' }),
      ),
      connectStepList(c.id, true),
      h(
        'div',
        { class: 'approve-actions' },
        h('button', {
          class: 'btn-ghost',
          text: mCards.viewPcScreen,
          onclick: () => openRemote(Number(wait.id), c.id),
        }),
      ),
    )
  }
  if (wait?.label === PICK_LABEL) {
    // Pick one (which account to use and so on): show the question as is, with a pick button
    const ask = st.connectSteps.get(c.id)?.at(-1)?.text ?? mCards.pickOne
    return h(
      'div',
      { class: 'card approve-card connect-card ask' },
      h(
        'div',
        { class: 'approve-head' },
        mark(true),
        h(
          'div',
          {},
          h('strong', { text: ask }),
          h('span', { class: 'meta', text: mCards.afterPick(c.name) }),
        ),
      ),
      connectStepList(c.id, true),
      pickChoices(wait.id, c.id) ??
        h(
          'div',
          { class: 'approve-actions' },
          h('button', {
            class: 'btn',
            text: mCards.pick,
            onclick: () => openOverlay({ kind: 'info', id: wait.id }),
          }),
        ),
    )
  }
  if (wait) {
    const what = wait.label.replace(ENTER_SUFFIX, '')
    return h(
      'div',
      { class: 'card approve-card connect-card ask' },
      h(
        'div',
        { class: 'approve-head' },
        mark(true),
        h(
          'div',
          {},
          h('strong', { text: mCards.isNeeded(what, josa(what, SUBJECT_JOSA)) }),
          h('span', { class: 'meta', text: mCards.afterEnter(c.name) }),
        ),
      ),
      connectStepList(c.id, true),
      h(
        'div',
        { class: 'approve-actions' },
        h('button', {
          class: 'btn',
          text: wait.label,
          onclick: () => openOverlay({ kind: wait.kind === 'login' ? 'login' : 'info', id: wait.id }),
        }),
      ),
    )
  }
  return h(
    'div',
    { class: 'card approve-card connect-card' },
    h(
      'div',
      { class: 'approve-head' },
      mark(true),
      h(
        'div',
        {},
        // Before a sign-in tab exists Dool2 is only looking (is the browser signed in, which accounts): no screen to watch yet
        h('strong', {
          text: busy
            ? st.connectLive.has(c.id)
              ? mCards.loggingIn(c.name)
              : mCards.lookingAt(c.name)
            : mCards.connectTitle(c.name),
        }),
        h('span', {
          class: 'meta',
          text: busy
            ? st.connectLive.has(c.id)
              ? mCards.watchBelow
              : mCards.lookingMeta
            : browser
              ? connectHow(c)
              : mCards.turnOnInConnect,
        }),
      ),
      busy && !st.connectSteps.get(c.id)?.length ? h('span', { class: 'spin' }) : undefined,
    ),
    busy ? connectPeek(c.id) : undefined,
    busy
      ? connectStepList(c.id)
      : h(
          'div',
          { class: 'approve-actions' },
          h('button', {
            class: 'btn',
            // Google and the like: one tap opens the account chooser itself (no sheet in between, ADR 0041)
            text: c.account?.pick ? mdCred.pickAccount : mCards.connectDo,
            onclick: () => {
              // Look first: the PC checks whether its browser is already signed in (or which Google accounts it has) and
              // this card asks; the ID and password card opens only when needed (ADR 0041)
              if (browser && st.needCreds.has(c.id)) return openOverlay({ kind: 'connect', id: c.id })
              startLook(c.id)
            },
          }),
        ),
  )
}

/**
 * Connection state for the same site as a login request (a card Dool2 raised while working).
 * If an easy login is in progress or stopped on the person's turn, the login card shows that state too (no going in circles)
 */
export function loginLink(origin: string) {
  const cid = cardIdFor(origin)
  if (!cid) return undefined
  const busy = st.connecting.has(cid)
  const fail = st.connectFails.get(cid)
  return busy || fail ? { cid, busy, fail } : undefined
}

/** Tapping a login card under "waiting for me": the screen if it is the person's turn, the chat (card) if in progress, else the login sheet */
export function loginInline(rec: LoginRecordMessage): HTMLElement {
  const r = loginFor(rec)
  // Same site being linked by easy login, or stopped: same look as the connect card (steps, reason, open screen)
  const link = r?.status === 'pending' ? loginLink(r.origin) : undefined
  if (link) return connectInline({ kind: 'connect', service: link.cid }, true)
  if (r?.status !== 'pending')
    return h(
      'p',
      { class: 'done-line' },
      icon('lock'),
      r?.status === 'saved' ? mCards.loginSaved(r.site) : mCards.loginDone(rec.site || mCards.siteFallback),
    )
  return h(
    'div',
    { class: 'card approve-card' },
    h(
      'div',
      { class: 'approve-head' },
      withLogo(h('span', { class: 'svc-mark', text: [...r.site][0] ?? '' }), cardIdFor(r.origin)),
      h(
        'div',
        {},
        h('strong', { text: mCards.loginNeeded(r.site) }),
        h('span', { class: 'meta', text: hostOf(r.origin) }),
      ),
    ),
    h(
      'div',
      { class: 'approve-actions' },
      h('button', {
        class: 'btn',
        text: mCards.loginDo,
        onclick: () => openOverlay({ kind: 'login', id: r.id }),
      }),
    ),
  )
}
