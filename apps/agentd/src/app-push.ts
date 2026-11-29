// Store app notifications (ADR 0042, amended for v2 in ADR 0080). The phone app runs in a WebView, which cannot get web
// push, so the store app registers with FCM and hands the PC its token plus a 32-byte notification key it made itself.
//
// - A notification is only a wake-up: a fixed, generic line per kind ("an approval is waiting") and where to open.
//   No label, amount, site, recipient or answer text is ever put in it; the app fetches the real content over the
//   encrypted link once it opens.
// - Even that generic line is sealed with the phone's own key (AES-256-GCM), so neither the relay nor FCM learns what
//   kind of thing happened.
// - The official relay hands the ciphertext to FCM as a data message (apps/relay/src/push.ts). The FCM sending key
//   belongs to the store app's Firebase project, so it lives on the official relay, never in this open source PC app.
import { createCipheriv, randomBytes } from 'node:crypto'
import type { AppPushReg } from '@dool2/protocol'
import { OFFICIAL_RELAY } from '@dool2/protocol/link'

/** Where the PC hands notifications to (the official relay). */
export const APP_PUSH_URL = `${OFFICIAL_RELAY}/push`

/** FCM data messages are at most 4KB: the sealed content stays well under that. */
export const APP_PUSH_MAX = 3_000

const TOKEN_RE = /^[\w:.-]{20,4096}$/

/** What a wake-up can be about. Each kind has one fixed line in the phone copy (locales/phone.ts). */
export type PushKind = 'approval' | 'ask' | 'login' | 'info' | 'handoff' | 'device' | 'note' | 'done'

/** The sealed notification the phone opens (PushService.java reads exactly these fields). */
export interface PushMessage {
  title: string
  body: string
  /** A notification with the same tag replaces the earlier one. */
  tag: string
  /** Tail of the app address to open when tapped (`#a=<approval id>`, `#t=main`). */
  url?: string
}

export type PushResult = 'sent' | 'gone' | 'failed'

/** Hands one sealed notification to the relay. Injected in tests. */
export type PushSender = (reg: AppPushReg, msg: PushMessage) => Promise<PushResult>

/** Checks what the phone sent before it is saved. */
export function validAppPush(reg: unknown): reg is AppPushReg {
  if (!reg || typeof reg !== 'object') return false
  const { token, key } = reg as Record<string, unknown>
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false
  if (typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) return false
  return Buffer.from(key, 'base64url').length === 32
}

/** Seals the notification for the phone: base64url(12-byte nonce || ciphertext || 16-byte tag). */
export function sealAppPush(key: string, msg: PushMessage): string {
  const k = Buffer.from(key, 'base64url')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', k, iv)
  let body = msg.body
  let plain = Buffer.from(JSON.stringify({ ...msg, body }))
  while (plain.length > (APP_PUSH_MAX * 3) / 4 - 28 && body.length > 0) {
    body = body.length > 80 ? `${body.slice(0, body.length - 80)}…` : ''
    plain = Buffer.from(JSON.stringify({ ...msg, body }))
  }
  const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
  return Buffer.concat([iv, ct]).toString('base64url')
}

/** Hands one notification to the relay. 'gone' means FCM no longer knows the token (the app was removed, etc.). */
export async function sendAppPush(
  reg: AppPushReg,
  msg: PushMessage,
  opts: { fetch?: typeof fetch; url?: string } = {},
): Promise<PushResult> {
  try {
    const res = await (opts.fetch ?? fetch)(opts.url ?? APP_PUSH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: reg.token, data: sealAppPush(reg.key, msg) }),
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 410) return 'gone'
    return res.ok ? 'sent' : 'failed'
  } catch {
    return 'failed'
  }
}
