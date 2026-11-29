import { describe, expect, it } from 'vitest'
import { PHONE_IMAGE_MAX_CHARS, phoneImage } from './phone-image.js'

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]).toString(
  'base64',
)
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4, 5, 6,
]).toString('base64')

describe('a photo from the phone (ADR 0084)', () => {
  it('takes a JPEG or PNG by its bytes, bare or as a data URL', () => {
    expect(phoneImage(jpeg)).toEqual({ mediaType: 'image/jpeg', data: jpeg })
    expect(phoneImage(`data:image/jpeg;base64,${png}`)).toEqual({ mediaType: 'image/png', data: png })
  })
  it('drops anything else: not a picture, not base64, too big, missing', () => {
    expect(phoneImage(Buffer.from('<script>alert(1)</script>').toString('base64'))).toBeUndefined()
    expect(phoneImage('not base64 at all!')).toBeUndefined()
    expect(phoneImage(jpeg + 'A'.repeat(PHONE_IMAGE_MAX_CHARS))).toBeUndefined()
    expect(phoneImage(undefined)).toBeUndefined()
  })
})
