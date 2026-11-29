// After onboarding, the bearer token alone must not remove a brake: raising the spending cap and replacing the paired
// phone key both need a signature by the already-paired phone (ADR 0047). Lowering the cap and the first pairing
// need none.

import { generateDeviceKeyPair, newCapUpdateEnvelope, signCapUpdate } from '@dool2/approvals'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { newDeviceChangeEnvelope, signDeviceChange } from './device-change.js'
import { type RunningHttpServer, startHttpServer } from './http.js'

const TOKEN = 'tok'
const headers = { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }

function makeAgentd(opts: { devicePublicKeyPem?: string; now?: () => number } = {}): Agentd {
  return new Agentd({
    brain: scriptedBrain([[{ kind: 'turn_end', stop: 'done' }]]),
    bridges: makeFakeBridges(),
    ...opts,
  })
}

let running: RunningHttpServer | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

describe('spending cap changes', () => {
  it('onboarding sets the cap unsigned; with no phone paired yet it can still be changed', () => {
    const agentd = makeAgentd()
    expect(agentd.setSpendingCap({ amountKrw: 50_000, period: 'day' }).ok).toBe(true)
    expect(agentd.setSpendingCap({ amountKrw: 80_000, period: 'day' }).ok).toBe(true)
  })

  it('after a phone paired, raising the cap unsigned is refused and lowering is allowed', () => {
    const device = generateDeviceKeyPair()
    const agentd = makeAgentd({ devicePublicKeyPem: device.publicKeyPem })
    expect(agentd.setSpendingCap({ amountKrw: 50_000, period: 'day' }).ok).toBe(true)
    const raise = agentd.setSpendingCap({ amountKrw: 5_000_000, period: 'day' })
    expect(raise).toEqual({ ok: false, reason: 'signature-required' })
    expect(agentd.setSpendingCap({ amountKrw: 50_000, period: 'month' }).ok).toBe(false)
    expect(agentd.spending().cap?.amountKrw).toBe(50_000)
    expect(agentd.setSpendingCap({ amountKrw: 10_000, period: 'day' }).ok).toBe(true)
    expect(agentd.spending().cap?.amountKrw).toBe(10_000)
  })

  it('a phone-signed update raises it once; a replay or a stale update is refused', () => {
    let clock = 1_000_000
    const device = generateDeviceKeyPair()
    const agentd = makeAgentd({ devicePublicKeyPem: device.publicKeyPem, now: () => clock })
    agentd.setSpendingCap({ amountKrw: 50_000, period: 'day' })
    const envelope = newCapUpdateEnvelope(200_000, 'day', clock)
    const signed = { envelope, signature: signCapUpdate(envelope, device.privateKeyPem) }
    expect(agentd.updateSpendingCap(signed).ok).toBe(true)
    agentd.setSpendingCap({ amountKrw: 10_000, period: 'day' })
    expect(agentd.updateSpendingCap(signed)).toEqual({ ok: false, reason: 'replayed' })
    expect(agentd.spending().cap?.amountKrw).toBe(10_000)

    const old = newCapUpdateEnvelope(300_000, 'day', clock)
    clock += 11 * 60_000
    expect(
      agentd.updateSpendingCap({ envelope: old, signature: signCapUpdate(old, device.privateKeyPem) }),
    ).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('POST /spending-cap { cap } cannot raise the cap once a phone is paired', async () => {
    const device = generateDeviceKeyPair()
    const agentd = makeAgentd({ devicePublicKeyPem: device.publicKeyPem })
    agentd.setSpendingCap({ amountKrw: 50_000, period: 'day' })
    running = await startHttpServer({ agentd, token: TOKEN })
    const raise = await fetch(`${running.url}/spending-cap`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cap: { amountKrw: 9_000_000, period: 'day' } }),
    })
    expect(raise.status).toBe(403)
    expect(agentd.spending().cap?.amountKrw).toBe(50_000)
    const lower = await fetch(`${running.url}/spending-cap`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cap: { amountKrw: 20_000, period: 'day' } }),
    })
    expect(lower.status).toBe(200)
    expect(agentd.spending().cap?.amountKrw).toBe(20_000)
  })
})

describe('phone key changes', () => {
  it('the first pairing needs no proof; re-pairing the same key is fine', () => {
    const device = generateDeviceKeyPair()
    const agentd = makeAgentd()
    expect(agentd.registerDevice(device.publicKeyPem)).toEqual({ ok: true, replaced: false })
    expect(agentd.registerDevice(device.publicKeyPem)).toEqual({ ok: true, replaced: false })
  })

  it('a different key without a proof, or with a proof by the wrong key, is refused and the paired key stays', () => {
    const device = generateDeviceKeyPair()
    const attacker = generateDeviceKeyPair()
    const agentd = makeAgentd({ devicePublicKeyPem: device.publicKeyPem })
    expect(agentd.registerDevice(attacker.publicKeyPem)).toEqual({ ok: false, reason: 'proof-required' })
    const selfSigned = newDeviceChangeEnvelope(attacker.publicKeyPem)
    expect(
      agentd.registerDevice(attacker.publicKeyPem, {
        envelope: selfSigned,
        signature: signDeviceChange(selfSigned, attacker.privateKeyPem),
      }),
    ).toEqual({ ok: false, reason: 'bad-proof' })
    // still the original key: a re-pair of it is a no-op, not a replacement
    expect(agentd.registerDevice(device.publicKeyPem)).toEqual({ ok: true, replaced: false })
  })

  it('a proof signed by the paired key replaces it, once, and only for the key it names', () => {
    const device = generateDeviceKeyPair()
    const next = generateDeviceKeyPair()
    const other = generateDeviceKeyPair()
    const agentd = makeAgentd({ devicePublicKeyPem: device.publicKeyPem })
    const envelope = newDeviceChangeEnvelope(next.publicKeyPem)
    const proof = { envelope, signature: signDeviceChange(envelope, device.privateKeyPem) }
    expect(agentd.registerDevice(other.publicKeyPem, proof)).toEqual({ ok: false, reason: 'bad-proof' })
    expect(agentd.registerDevice(next.publicKeyPem, proof)).toEqual({ ok: true, replaced: true })
    expect(agentd.registerDevice(device.publicKeyPem, proof).ok).toBe(false)
  })

  it('POST /pair with only the bearer token cannot swap the paired phone key', async () => {
    const device = generateDeviceKeyPair()
    const attacker = generateDeviceKeyPair()
    const agentd = makeAgentd()
    running = await startHttpServer({ agentd, token: TOKEN })
    const pair = (publicKeyPem: string, extra: Record<string, unknown> = {}) =>
      fetch(`${running?.url}/pair`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ deviceId: 'd', publicKeyPem, pairedAt: 1, ...extra }),
      })
    expect((await pair(device.publicKeyPem)).status).toBe(200)
    expect((await pair(attacker.publicKeyPem)).status).toBe(403)
    const envelope = newDeviceChangeEnvelope(attacker.publicKeyPem)
    const proof = { envelope, signature: signDeviceChange(envelope, device.privateKeyPem) }
    expect((await pair(attacker.publicKeyPem, { proof })).status).toBe(200)
  })
})
