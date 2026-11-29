import { describe, expect, it } from 'vitest'
import { userLine } from './session.js'

describe('a picture the person attached (ADR 0084)', () => {
  it('goes into the stdin line as an image block before the text', () => {
    const line = JSON.parse(userLine('what is this?', 'u1', [{ mediaType: 'image/png', data: 'QUJD' }]))
    expect(line.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      { type: 'text', text: 'what is this?' },
    ])
  })
  it('a message without one stays a plain string', () => {
    expect(JSON.parse(userLine('hi', 'u2')).message.content).toBe('hi')
  })
})
