// "Use the code from my texts" under a code field (ADR 0084). Opt-in each time: the person presses the button, then
// the phone's own consent screen shows the one text it caught and asks again. Only the digits come back, and they go
// into this code field the same way typing would: from there into the page field on the PC, never to Dool2's AI.
import { h } from './dom.js'
import { lang } from './lang.js'
import { smsCodeText } from './locales/sms-code.js'
import { smsCodeAvailable, smsCodeCancel, smsCodeRead } from './native.js'

const t = smsCodeText(lang)
let availableOnce: Promise<boolean> | undefined

/** A small button that fills `otp` (an otpBoxes element) from an incoming text. Hidden where the phone cannot. */
export function smsCodeButton(otp: HTMLElement): HTMLElement {
  const b = h('button', { class: 'btn-text otp-sms', text: t.fromTexts })
  b.type = 'button'
  b.hidden = true
  availableOnce ??= smsCodeAvailable()
  void availableOnce.then((ok) => {
    b.hidden = !ok
  })
  let waiting = false
  b.addEventListener('click', async () => {
    if (waiting) {
      smsCodeCancel()
      return
    }
    waiting = true
    b.textContent = t.waiting
    const code = await smsCodeRead()
    waiting = false
    b.textContent = code ? t.fromTexts : t.none
    if (!code) return
    const inp = otp.querySelector<HTMLInputElement>('.otp-input')
    if (!inp) return
    inp.value = code
    inp.dispatchEvent(new Event('input'))
    // A box without a fixed length sends with Enter
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  })
  return b
}
