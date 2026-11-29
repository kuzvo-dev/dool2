import { createDecipheriv } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { APP_PUSH_MAX, sealAppPush, sendAppPush, validAppPush } from './app-push.js'

const key = Buffer.alloc(32, 3).toString('base64url')

function openSealed(data: string) {
  const b = Buffer.from(data, 'base64url')
  const d = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), b.subarray(0, 12))
  d.setAuthTag(b.subarray(b.length - 16))
  return JSON.parse(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString())
}

describe('store app notification sealing (ADR 0042/0080)', () => {
  it('checks the token and key the phone sent', () => {
    expect(validAppPush({ token: 'a'.repeat(40), key })).toBe(true)
    expect(validAppPush({ token: 'a'.repeat(40), key: 'abc' })).toBe(false)
    expect(validAppPush({ token: 'bad token with spaces', key })).toBe(false)
    expect(validAppPush(null)).toBe(false)
  })

  it('only the phone key opens the notification', () => {
    const msg = { title: 'Approval needed', body: 'Open to check.', tag: 'a-1', url: '#a=1' }
    const sealed = sealAppPush(key, msg)
    expect(sealed).not.toContain('Approval')
    expect(openSealed(sealed)).toEqual(msg)
  })

  it('cuts a long body so it fits one FCM message', () => {
    const sealed = sealAppPush(key, { title: 't', body: 'x'.repeat(5_000), tag: 'x' })
    expect(sealed.length).toBeLessThanOrEqual(APP_PUSH_MAX)
  })

  it('hands only the token and ciphertext to the relay; 410 means gone', async () => {
    const calls: { url: string; body: { token: string; data: string } }[] = []
    let status = 200
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(null, { status })
    }) as unknown as typeof fetch
    const reg = { token: 'a'.repeat(40), key }
    expect(await sendAppPush(reg, { title: 'hello', body: 'b', tag: 't' }, { fetch: fake })).toBe('sent')
    expect(calls[0]?.url).toBe('https://relay.dool2.com/push')
    expect(Object.keys(calls[0]?.body ?? {}).sort()).toEqual(['data', 'token'])
    expect(JSON.stringify(calls[0]?.body)).not.toContain('hello')
    status = 410
    expect(await sendAppPush(reg, { title: 'x', body: 'y', tag: 't' }, { fetch: fake })).toBe('gone')
    status = 500
    expect(await sendAppPush(reg, { title: 'x', body: 'y', tag: 't' }, { fetch: fake })).toBe('failed')
  })
})
