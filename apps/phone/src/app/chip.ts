// Phone app: signing a change with this phone's security-chip key (ADR 0043, 0079). Vault edits and reveals, the
// spending cap and letting a new phone take over all need a fresh chip signature over the exact request; the PC
// verifies it with the key it registered and accepts it once, within 2 minutes. The `pay` key is used when the phone
// has one (it asks for the phone lock first); else the `plain` key.
import { lang } from '../lang.js'
import { chipText } from '../locales/chip.js'
import { approveSign, isNative } from '../native.js'
import { st } from './core.js'

export const tChip = chipText(lang)

/** A chip signature over `text`, or a one-line reason it could not be made (shown as a toast) */
export async function chipSign(
  text: (at: number) => string,
  title: string,
  subtitle?: string,
): Promise<{ ok: true; at: number; sig: string; key: 'pay' | 'plain' } | { ok: false; why: string }> {
  if (!isNative()) return { ok: false, why: tChip.needsApp }
  if (!st.pc?.approveKeys) return { ok: false, why: tChip.needsKeys }
  const key = st.pc.payKey ? 'pay' : 'plain'
  const at = Date.now()
  const r = await approveSign(key, text(at), title, subtitle)
  if (r === 'cancel') return { ok: false, why: tChip.cancelled }
  if (!r) return { ok: false, why: tChip.signFailed }
  return { ok: true, at, sig: r, key }
}
