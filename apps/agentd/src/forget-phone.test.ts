import { readFileSync } from 'node:fs'
import { generateDeviceKeyPair } from '@dool2/approvals'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import {
  type AuditEntry,
  checkRecoveryCode,
  hashRecoveryCode,
  newRecoveryCode,
  normalizeRecoveryCode,
  RECOVERY_MAX_FAILURES,
} from './forget-phone.js'
import { REMOTE_OPERATIONS } from './legacy-phone.js'

const brain = { id: 'pi' as const, label: 'none', ready: async () => true, async *run() {} }

function setup(clock = { t: 1_000 }) {
  const audit: AuditEntry[] = []
  const saved: (string | undefined)[] = []
  let forgotten = 0
  const agentd = new Agentd({
    brain,
    bridges: makeFakeBridges(),
    now: () => clock.t,
    audit: (e) => audit.push(e),
    onRecoveryCodeHash: (h) => saved.push(h),
    onDeviceForgotten: () => forgotten++,
  })
  return { agentd, audit, saved, forgotten: () => forgotten, clock }
}

describe('recovery code (ADR 0065)', () => {
  it('is 16 unambiguous characters in four groups, and only its salted hash is checked', () => {
    const code = newRecoveryCode()
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
    const hash = hashRecoveryCode(code)
    expect(hash).not.toContain(normalizeRecoveryCode(code))
    expect(checkRecoveryCode(code.toLowerCase().replaceAll('-', ' '), hash)).toBe(true)
    expect(checkRecoveryCode('0000-0000-0000-0000', hash)).toBe(false)
    expect(checkRecoveryCode(code, 'garbage')).toBe(false)
    expect(normalizeRecoveryCode('ab-io l')).toBe('AB101')
  })
})

describe('forget this phone (ADR 0065)', () => {
  it('needs the on-screen confirm and the recovery code; then a new phone pairs without a device-change proof', () => {
    const h = setup()
    const first = generateDeviceKeyPair()
    expect(h.agentd.forgetDevice({ via: 'os-user' }, { confirmed: true })).toEqual({
      ok: false,
      reason: 'no-device',
    })
    expect(h.agentd.registerDevice(first.publicKeyPem)).toEqual({ ok: true, replaced: false })
    const code = h.agentd.recoveryCode()
    expect(code).toBeDefined()
    expect(h.saved).toHaveLength(1)
    h.agentd.recoveryCodeShown()
    expect(h.agentd.recoveryCode()).toBeUndefined()

    // The lost phone's replacement cannot pair over the old key without a proof it cannot make.
    const second = generateDeviceKeyPair()
    expect(h.agentd.registerDevice(second.publicKeyPem)).toEqual({ ok: false, reason: 'proof-required' })

    expect(
      h.agentd.forgetDevice({ via: 'recovery-code', code: code as string }, { confirmed: false }),
    ).toEqual({
      ok: false,
      reason: 'not-confirmed',
    })
    expect(h.agentd.forgetDevice({ via: 'recovery-code', code: 'WRONG-CODE' }, { confirmed: true })).toEqual({
      ok: false,
      reason: 'bad-code',
    })
    expect(h.agentd.hasDevice()).toBe(true)
    expect(
      h.agentd.forgetDevice({ via: 'recovery-code', code: code as string }, { confirmed: true }),
    ).toEqual({
      ok: true,
    })
    expect(h.agentd.hasDevice()).toBe(false)
    expect(h.forgotten()).toBe(1)
    expect(h.saved.at(-1)).toBeUndefined()
    expect(h.agentd.registerDevice(second.publicKeyPem)).toEqual({ ok: true, replaced: false })

    // Audit: two refusals and one forget, never the code itself.
    expect(h.audit.map((a) => [a.kind, a.reason ?? a.via])).toEqual([
      ['device-forget-refused', 'no-device'],
      ['device-forget-refused', 'not-confirmed'],
      ['device-forget-refused', 'bad-code'],
      ['device-forgotten', 'recovery-code'],
    ])
    expect(JSON.stringify(h.audit)).not.toContain(normalizeRecoveryCode(code as string))
  })

  it('the OS user check is enough presence, and the forget drops approvals and full-auto', () => {
    const h = setup()
    h.agentd.registerDevice(generateDeviceKeyPair().publicKeyPem)
    const heard: string[] = []
    h.agentd.onDeviceForgotten(() => heard.push('forgot'))
    expect(h.agentd.forgetDevice({ via: 'os-user' }, { confirmed: true })).toEqual({ ok: true })
    expect(heard).toEqual(['forgot'])
    expect(h.agentd.level).toBe('ask')
    expect(h.agentd.pending()).toEqual([])
  })

  it('locks the code for 15 minutes after five wrong tries', () => {
    const h = setup()
    h.agentd.registerDevice(generateDeviceKeyPair().publicKeyPem)
    const code = h.agentd.recoveryCode() as string
    for (let i = 0; i < RECOVERY_MAX_FAILURES; i++)
      h.agentd.forgetDevice({ via: 'recovery-code', code: 'nope' }, { confirmed: true })
    expect(h.agentd.forgetDevice({ via: 'recovery-code', code }, { confirmed: true })).toEqual({
      ok: false,
      reason: 'locked',
    })
    h.clock.t += 15 * 60_000 + 1
    expect(h.agentd.forgetDevice({ via: 'recovery-code', code }, { confirmed: true })).toEqual({ ok: true })
  })

  it('no relay, phone or HTTP path can call it', () => {
    // `pay-choice-forget` forgets a site's remembered payment choice (ADR 0083), not a phone.
    const ops = Object.keys(REMOTE_OPERATIONS).filter((k) => k !== 'pay-choice-forget')
    expect(ops.some((k) => /forget|unpair|recover/i.test(k))).toBe(false)
    for (const file of ['relay-bridge.ts', 'legacy-phone.ts', 'http.ts']) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      expect(src, file).not.toMatch(/forgetDevice\s*\(|recoveryCode\s*\(/)
    }
  })
})
