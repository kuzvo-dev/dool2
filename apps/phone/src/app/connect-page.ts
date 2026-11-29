// Phone app: the connections page (connections.ts draws it). The list comes from the PC (the service cards that ship
// with Dool2's skills); [Connect] opens the ID and password sheet, which goes straight into the PC vault.
import { type ConnectCtx, connectionsView, serviceView } from '../connections.js'
import { h, icon } from '../dom.js'
import { ask } from './ask.js'
import { mSet, send, st } from './core.js'
import { openOverlay, pageSettled, render, setTab, shell } from './shell.js'

function connectCtx(): ConnectCtx {
  return {
    ...(st.services ? { services: st.services } : {}),
    query: st.connectQuery,
    cat: st.connectCat,
    connecting: st.connecting,
    online: st.online,
    ...(st.opening ? { opening: st.opening } : {}),
    header: (title, back) =>
      h(
        'div',
        { class: back ? 'page-head sub' : 'page-head' },
        back && h('button', { class: 'fbtn small', label: mSet.back, onclick: back }, icon('back')),
        title && h(back ? 'h2' : 'h1', { class: back ? 'title-2' : 'ptitle', text: title }),
      ),
    home: () => setTab('chat'),
    list: () => {
      st.connectDetail = undefined
      render()
      shell?.page.scrollTo({ top: 0 })
    },
    detail: (id) => {
      st.connectDetail = id
      render()
      shell?.page.scrollTo({ top: 0 })
    },
    setQuery: (q) => {
      // The list redrew itself in place: only remember the search text
      st.connectQuery = q
      pageSettled()
    },
    setCat: (c) => {
      st.connectCat = c
      pageSettled()
    },
    // The v2 PC connects with the ID and password the person gives once (connect-login -> vault)
    open: (id) => openOverlay({ kind: 'connect', id }),
    mark: (id, on) => void send({ kind: 'connect', id, action: on ? 'mark' : 'unmark' }),
    tryAsk: (text) => {
      setTab('chat')
      ask(text)
    },
  }
}

/** The connections tab: the list, or one service's detail. Asks the PC for the list when it has none yet. */
export function connectView(): HTMLElement {
  if (!st.services && st.online) void send({ kind: 'connections' })
  return st.connectDetail ? serviceView(connectCtx(), st.connectDetail) : connectionsView(connectCtx())
}
