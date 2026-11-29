import { describe, expect, it } from 'vitest'
import { retryAfterMs } from './retry.js'

describe('retryAfterMs', () => {
  const now = Date.parse('2026-11-29T00:00:00Z')
  it('reads seconds, ms and an HTTP date', () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '3' }), now)).toBe(3000)
    expect(retryAfterMs(new Headers({ 'retry-after-ms': '250' }), now)).toBe(250)
    expect(retryAfterMs(new Headers({ 'retry-after': 'Sun, 29 Nov 2026 00:00:05 GMT' }), now)).toBe(5000)
  })
  it('prefers retry-after-ms and ignores junk', () => {
    expect(retryAfterMs(new Headers({ 'retry-after-ms': '100', 'retry-after': '9' }), now)).toBe(100)
    expect(retryAfterMs(new Headers({ 'retry-after': 'soon' }), now)).toBeUndefined()
    expect(retryAfterMs(new Headers(), now)).toBeUndefined()
  })
})
