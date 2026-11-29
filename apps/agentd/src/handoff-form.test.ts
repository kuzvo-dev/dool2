import { SNAP_ROLE_WORDS as W } from '@dool2/browser'
import { describe, expect, it } from 'vitest'
import { type HandoffCaller, HandoffController } from './handoff.js'

/** A handed-over sign-in page: an id field holding the page's own value, a password, a phone field and two buttons. */
function signInCaller(): HandoffCaller & { calls: { cmd: string; args?: Record<string, unknown> }[] } {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = []
  const described: Record<string, { name: string; type: string }> = {
    e1: { name: 'Email', type: 'email' },
    e2: { name: '', type: 'password' },
    e3: { name: 'Phone number', type: 'tel' },
    e8: { name: '인증번호 6자리', type: 'text' },
  }
  return {
    calls,
    async call(cmd, args) {
      calls.push({ cmd, ...(args ? { args } : {}) })
      if (cmd === 'snapshot')
        return {
          url: 'https://shop.example.com/login?next=/cart',
          title: 'Sign in',
          text: `Sign in [e1 ${W.input} "kim@page-value.example"] [e2 ${W.password}] [e3 ${W.input} "Phone number"] [e4 ${W.checkbox} "Keep me signed in"] [e5 ${W.link} "Help"] [e6 ${W.button} "Forgot?"] [e8 ${W.input}] [e7 ${W.button} "Sign in"]`,
        }
      if (cmd === 'describe') return described[String(args?.ref)] ?? {}
      return {}
    },
  }
}

describe('the fields-only view of a handed-over tab (ADR 0084)', () => {
  it('lists text fields by label (never the page value) and buttons, only while handed over', async () => {
    const caller = signInCaller()
    const h = new HandoffController({ caller })
    expect(await h.form(7)).toEqual({ ok: false, reason: 'not-handed-over' })
    void h.begin({ tabId: 7, reason: 'Please sign in', why: 'identity' })
    const r = await h.form(7)
    if (!r.ok) throw new Error('expected a form')
    expect(r.form).toEqual({
      title: 'Sign in',
      url: 'shop.example.com',
      fields: [
        { id: 'e1', kind: 'email', label: 'Email' },
        { id: 'e2', kind: 'secret', label: '' },
        { id: 'e3', kind: 'tel', label: 'Phone number' },
        { id: 'e8', kind: 'text', label: '인증번호 6자리', code: true },
      ],
      buttons: [
        { id: 'e6', label: 'Forgot?' },
        { id: 'e7', label: 'Sign in', main: true },
      ],
    })
    expect(JSON.stringify(r.form)).not.toContain('page-value')
    expect(h.owner(7)).toBe('person')
  })

  it('types only into listed fields, presses only a listed button, and stops once Done', async () => {
    const caller = signInCaller()
    const h = new HandoffController({ caller })
    void h.begin({ tabId: 7, reason: 'Please sign in', why: 'identity' })
    expect((await h.formFill(7, [{ id: 'e1', value: 'x' }], undefined)).ok).toBe(false) // not listed yet
    await h.form(7)
    caller.calls.length = 0
    const r = await h.formFill(
      7,
      [
        { id: 'e2', value: 'pw-typed-on-phone' },
        { id: 'e4', value: 'on' },
        { id: 'e99', value: 'nope' },
      ],
      'e7',
    )
    expect(r.ok).toBe(true)
    expect(caller.calls).toEqual([
      { cmd: 'type', args: { tabId: 7, ref: 'e2', text: 'pw-typed-on-phone' } },
      { cmd: 'click', args: { tabId: 7, ref: 'e7' } },
    ])
    h.done(7, 'phone')
    expect((await h.formFill(7, [{ id: 'e1', value: 'x' }], undefined)).ok).toBe(false)
  })
})
