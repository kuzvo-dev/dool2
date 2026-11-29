import { saveConv } from '../store.js'
import { chatVars } from './chat.js'
import { coreVars, send, st } from './core.js'
import { render, shellVars } from './shell.js'

// ── Requests ──

/** Send a request: show my message right away and send it to the PC */
export function ask(text: string) {
  const t = text.trim()
  if (!t || !st.online) return
  chatVars.awayFrom = undefined
  st.pending.push({ id: ++coreVars.pendingSeq, text: t, at: Date.now() })
  setTimeout(render, 12_500)
  st.draft = ''
  st.tab = 'chat'
  shellVars.stickToBottom = true
  render()
  void send({ kind: 'ask', text: t })
}

let convSaveTimer: ReturnType<typeof setTimeout> | undefined
let convSavedLast = ''
/** Keeps the last 40 conversation lines on the phone (only when changed, batched for 1 second) */
export function keepConv() {
  if (!st.convLoaded) return
  const tail = st.conv.slice(-40)
  const sig = `${tail.length}:${tail.at(-1)?.id ?? ''}`
  if (sig === convSavedLast) return
  clearTimeout(convSaveTimer)
  convSaveTimer = setTimeout(() => {
    convSavedLast = sig
    void saveConv(tail).catch(() => undefined)
  }, 1000)
}
