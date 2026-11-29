import { describe, expect, it } from 'vitest'
import {
  type ActionForEnvelope,
  bindingHash,
  envelopeForAction,
  resolveApproval,
  targetFingerprint,
} from './action.js'
import { envelopeHash } from './envelope.js'

const pay: ActionForEnvelope = {
  tier: 'pay',
  label: 'click e7',
  amountKrw: 50_000,
  origin: 'https://shop.example.com',
  target: 'page:click|button|Pay 50,000 won||e7',
  provenance: 'page',
}

describe('envelopeForAction — issued on the real clock, bound to the facts', () => {
  it('carries issuedAt/expiresAt from the injected clock, a random nonce and the binding', () => {
    const env = envelopeForAction(pay, { now: 1_000, ttlMs: 60_000 })
    expect(env).toMatchObject({
      issuedAt: 1_000,
      expiresAt: 61_000,
      createdAt: 1_000,
      binding: bindingHash(pay),
    })
    expect(env.origin).toBe('https://shop.example.com')
    expect(env.provenance).toBe('page')
    const again = envelopeForAction(pay, { now: 1_000, ttlMs: 60_000 })
    expect(again.nonce).not.toBe(env.nonce)
    expect(envelopeHash(again)).not.toBe(envelopeHash(env))
    expect(again.binding).toBe(env.binding)
  })

  it('changes the binding when any bound fact changes', () => {
    const base = bindingHash(pay)
    expect(bindingHash({ ...pay, amountKrw: 50_001 })).not.toBe(base)
    expect(bindingHash({ ...pay, origin: 'https://evil.example' })).not.toBe(base)
    expect(bindingHash({ ...pay, target: 'page:click|button|Pay 90,000 won||e7' })).not.toBe(base)
    expect(bindingHash({ ...pay, merchant: 'Other' })).not.toBe(base)
    expect(bindingHash({ ...pay, recipient: 'x' })).not.toBe(base)
    expect(bindingHash({ ...pay, tier: 'contact' })).not.toBe(base)
  })

  it('fingerprints a fetch by method, url and the body hash', () => {
    const a = targetFingerprint({ kind: 'page-fetch', method: 'POST', url: '/api/send', body: '{"to":"a"}' })
    const b = targetFingerprint({ kind: 'page-fetch', method: 'POST', url: '/api/send', body: '{"to":"b"}' })
    expect(a).toMatch(/^fetch:POST \/api\/send\|[0-9a-f]{64}$/)
    expect(a).not.toBe(b)
  })
})

describe('resolveApproval — recompute from the live action', () => {
  const approved = envelopeForAction(pay, { now: 1_000 })

  it('lets the same live action through', () => {
    expect(resolveApproval({ ...pay }, [approved])).toEqual({ ok: true, envelope: approved })
  })

  it('refuses when the page swapped the target or the amount, naming what changed', () => {
    const swapped = resolveApproval({ ...pay, target: 'page:click|button|Pay 90,000 won||e7' }, [approved])
    expect(swapped?.ok).toBe(false)
    expect(swapped && !swapped.ok ? swapped.reason : '').toMatch(/^target /)
    const more = resolveApproval({ ...pay, amountKrw: 90_000 }, [approved])
    expect(more && !more.ok ? more.reason : '').toMatch(/^amountKrw 90000 != approved 50000/)
  })

  it('returns undefined when nothing approved resembles the action', () => {
    expect(resolveApproval({ ...pay, label: 'click e9' }, [approved])).toBeUndefined()
    expect(resolveApproval(pay, [])).toBeUndefined()
  })
})
