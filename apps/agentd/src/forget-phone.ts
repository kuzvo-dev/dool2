// Lost-phone recovery (ADR 0065). Once a phone is paired, a different phone needs a device change signed by the paired
// key (device-change.ts) — which a person who LOST that phone cannot make. "Forget this phone" is the way out, and it
// is local-only: the desktop asks the person to confirm on screen and to prove they are at this PC — the OS user check
// (Touch ID on a Mac) where the OS offers one, or else the recovery code shown once at first pairing. The relay and
// the phone paths have no way to call it (pinned by tests). Every attempt is written to the audit log.
//
// The recovery code: 16 characters from a 32-letter alphabet without look-alikes (80 bits), shown in four groups. Only
// a salted scrypt hash is kept; checking is constant-time; five wrong codes lock the code out for 15 minutes.

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

/** Crockford base32: no I, L, O or U, so a code read off paper is not misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A fresh recovery code, e.g. `7KQ2-M9XD-4TPH-B1ZR`. */
export function newRecoveryCode(): string {
  const bytes = randomBytes(16)
  let out = ''
  for (let i = 0; i < 16; i++) out += ALPHABET[(bytes[i] ?? 0) % 32]
  return out.replace(/(.{4})(?=.)/g, '$1-')
}

/** The code as typed: case, spaces and dashes ignored; the look-alikes read as their digits. */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
}

/** A salted scrypt hash of the code: `scrypt$<salt b64>$<hash b64>`. The code itself is never stored. */
export function hashRecoveryCode(code: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(normalizeRecoveryCode(code), salt, 32)
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`
}

/** Whether `code` matches the stored hash (constant-time). A malformed stored value never matches. */
export function checkRecoveryCode(code: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$')
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false
  const want = Buffer.from(hashB64, 'base64')
  const got = scryptSync(normalizeRecoveryCode(code), Buffer.from(saltB64, 'base64'), want.length)
  return got.length === want.length && timingSafeEqual(got, want)
}

/**
 * How the person proved they are at this PC. `os-user`: the desktop ran the OS user check (Touch ID) and it passed.
 * `recovery-code`: the code they wrote down at first pairing. Only the desktop main process builds one of these.
 */
export type LocalPresence = { via: 'os-user' } | { via: 'recovery-code'; code: string }

/** The outcome of forgetting the paired phone. */
export type ForgetResult =
  | { ok: true }
  | { ok: false; reason: 'no-device' | 'not-confirmed' | 'bad-code' | 'no-code' | 'locked' }

/** Wrong recovery codes allowed before the code is locked out for {@link RECOVERY_LOCK_MS}. */
export const RECOVERY_MAX_FAILURES = 5
export const RECOVERY_LOCK_MS = 15 * 60_000

/** One security event for the audit log. Never a secret: no code, no key, only a short key fingerprint. */
export interface AuditEntry {
  at: number
  kind: 'device-forgotten' | 'device-forget-refused'
  via?: LocalPresence['via']
  reason?: string
  /** A short fingerprint of the device key involved (deviceKeyHash prefix). */
  key?: string
}
