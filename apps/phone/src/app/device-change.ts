// Phone app: a new phone asks to take over (ADR 0077). The PC holds the new phone until this phone answers; a chip
// signature over the exact new key moves payment approvals there and disconnects this phone. Declining is signed too,
// so nobody in between can answer for this phone.
import type { DeviceChangeView } from '@dool2/protocol'
import { deviceChangeSignText } from '@dool2/protocol/link'
import { doori, h, icon } from '../dom.js'
import { holdButton } from '../motion.js'
import { chipSign, tChip } from './chip.js'
import { send, st } from './core.js'
import { openOverlay, toast } from './shell.js'

/** The answer this phone sent last (the PC's result line closes the loop; an approve ends this phone's pairing) */
export const deviceVars: { answered?: 'approve' | 'reject' } = {}

async function answer(v: DeviceChangeView, decision: 'approve' | 'reject'): Promise<void> {
  const s = await chipSign(
    (at) => deviceChangeSignText(v.id, v.newKeyHash, decision, at),
    tChip.deviceSignTitle,
    v.name,
  )
  if (!s.ok) {
    toast(s.why)
    throw new Error(s.why)
  }
  deviceVars.answered = decision
  st.deviceChanges = st.deviceChanges.filter((x) => x.id !== v.id)
  await send({ kind: 'device-change', id: v.id, decision, at: s.at, sig: s.sig, key: s.key })
}

export function deviceChangeSheet(id: string): HTMLElement {
  const v = st.deviceChanges.find((x) => x.id === id)
  const sheet = h('section', { class: 'sheet float app-sheet rise' })
  if (!v) return sheet
  sheet.append(
    h(
      'button',
      { class: 'fbtn small sheet-x', label: tChip.deviceReject, onclick: () => openOverlay(undefined) },
      icon('close'),
    ),
    h(
      'div',
      { class: 'approve-head' },
      doori('asking', 40),
      h(
        'div',
        {},
        h('strong', { class: 'title-2', text: tChip.deviceTitle }),
        h('span', { class: 'meta', text: v.name }),
      ),
    ),
    h('p', { class: 'approve-what', text: tChip.deviceBody(v.name) }),
    h('p', { class: 'meta', text: tChip.deviceKey(v.newKeyHash.slice(0, 12)) }),
    h(
      'div',
      { class: 'approve-actions' },
      h('button', {
        class: 'btn-ghost',
        text: tChip.deviceReject,
        onclick: () =>
          void answer(v, 'reject').then(
            () => openOverlay(undefined),
            () => {},
          ),
      }),
      holdButton({
        label: tChip.deviceHold,
        done: tChip.deviceMoved,
        cls: 'btn btn-approve',
        onDone: () => answer(v, 'approve'),
        after: () => openOverlay(undefined),
      }),
    ),
  )
  return sheet
}
