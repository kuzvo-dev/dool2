// Phone app: store app notifications (ADR 0042, 0080). The PC wakes the phone with a generic, sealed line; this file
// registers the FCM token and this phone's notification key with the PC, and opens what a tapped notification points to.
import { type AppPushStatus, appPushRegister, appPushStatus, isNative } from '../native.js'
import { send, st } from './core.js'
import { openOverlay, render } from './shell.js'

/** What the phone allows right now (read by the settings row). */
export let appPush: AppPushStatus | undefined
let syncing = false
const APP_PUSH_SENT = 'dool2-app-push'

/**
 * Get the FCM token and this phone's notification key, and tell the PC when they changed or the PC lost them.
 * `ask` only when the person pressed [Turn on] (shows the permission dialog).
 */
export async function syncAppPush(ask = false): Promise<void> {
  if (!isNative() || syncing || !st.saved?.paired || !st.online) return
  syncing = true
  try {
    appPush = await appPushStatus()
    if (!appPush.available || (!appPush.allowed && !ask)) return
    const reg = await appPushRegister(ask)
    appPush = await appPushStatus()
    if (!reg) return
    const sig = `${reg.token}|${reg.key}`
    if (localStorage.getItem(APP_PUSH_SENT) !== sig || !st.pc?.appPush) {
      await send({ kind: 'app-push', reg })
      localStorage.setItem(APP_PUSH_SENT, sig)
    }
  } finally {
    syncing = false
    if (ask) render()
  }
}

/** Where a tapped notification asked to go (`#a=<approval id>` or `#t=…`), kept until the link is up. */
export const pushVars = { pendingOpen: '' }

/** If opened from a notification, go there: an approval opens its sheet (the PC resends it on `hello`), else the chat. */
export function openPending(): void {
  const m = /^#([at])=([\w-]+)$/.exec(pushVars.pendingOpen)
  if (!m || !st.saved?.paired) return
  pushVars.pendingOpen = ''
  history.replaceState(null, '', location.pathname)
  st.screen = { name: 'app' }
  if (m[1] === 'a' && st.approvals.has(m[2] as string)) openOverlay({ kind: 'approval', id: m[2] as string })
}
