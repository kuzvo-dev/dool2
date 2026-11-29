// A phone-signed change of the paired device key (ADR 0043/0047). Once a phone is paired, the loopback bearer token
// alone must not be enough to swap in a different key: whoever holds the device key can approve payments, so a new or
// replacement key is accepted only with a signature by the ALREADY-paired key over the exact new key. The scheme is
// the one @dool2/approvals uses for consent and cap updates: Ed25519 over the sha256 of a canonical, sorted JSON
// string, so a signature validates only for the exact key it names. The first pairing (no key yet) needs no proof.

import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto'

/** What the already-paired phone signs to let `newPublicKeyPem` become the device key. */
export interface DeviceChangeEnvelope {
  /** sha256 hex of the new device public key PEM (trimmed), so the signature binds exactly that key. */
  newKeyHash: string
  nonce: string
  createdAt: number
}

/** The proof carried with a pairing request once a phone is paired. */
export interface DeviceChangeProof {
  envelope: DeviceChangeEnvelope
  /** base64 Ed25519 signature by the currently paired device key. */
  signature: string
}

/** How long a signed device change stays usable. */
export const DEVICE_CHANGE_MAX_AGE_MS = 10 * 60_000

export function deviceKeyHash(publicKeyPem: string): string {
  return createHash('sha256').update(publicKeyPem.trim(), 'utf8').digest('hex')
}

function signingBytes(env: DeviceChangeEnvelope): Buffer {
  const canonical = JSON.stringify([
    ['createdAt', env.createdAt],
    ['newKeyHash', env.newKeyHash],
    ['nonce', env.nonce],
  ])
  return createHash('sha256').update(canonical, 'utf8').digest()
}

/** A fresh device-change envelope for `newPublicKeyPem`. Built and signed on the paired phone (and in tests). */
export function newDeviceChangeEnvelope(
  newPublicKeyPem: string,
  now: number = Date.now(),
): DeviceChangeEnvelope {
  return { newKeyHash: deviceKeyHash(newPublicKeyPem), nonce: randomUUID(), createdAt: now }
}

/** Sign a device change with the paired device's private key (PEM). Runs on the phone / in tests, never the daemon. */
export function signDeviceChange(env: DeviceChangeEnvelope, deviceKeyPem: string): string {
  return sign(null, signingBytes(env), createPrivateKey(deviceKeyPem)).toString('base64')
}

/** Verify a device-change signature with the currently paired public key. False (fail closed) on malformed input. */
export function verifyDeviceChange(
  env: DeviceChangeEnvelope,
  signature: string,
  devicePublicKeyPem: string,
): boolean {
  try {
    if (
      typeof env?.newKeyHash !== 'string' ||
      typeof env.nonce !== 'string' ||
      typeof env.createdAt !== 'number'
    ) {
      return false
    }
    return verify(
      null,
      signingBytes(env),
      createPublicKey(devicePublicKeyPem),
      Buffer.from(signature, 'base64'),
    )
  } catch {
    return false
  }
}
