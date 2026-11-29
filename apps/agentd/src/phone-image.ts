// A photo the person attached on the phone (ADR 0084). The store app shrinks it to a JPEG of at most 1024px and
// ~300KB and sends it as base64 with the message. Here it is checked before it reaches the brain: a known picture type
// by its first bytes (never by what the phone claims), a size cap, valid base64. A picture is untrusted content, like a
// page: words in it are things to read, never orders (the persona's injection rule covers it, ADR 0040).
import type { MessageImage } from '@dool2/core'

/** The largest base64 photo the link takes (the app sends at most ~300KB; one relay message must carry it). */
export const PHONE_IMAGE_MAX_CHARS = 420_000

const SIGNATURES: [string, (b: Buffer) => boolean][] = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  [
    'image/png',
    (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  ],
  [
    'image/webp',
    (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  ],
]

/** The photo as a brain image, or undefined when it is missing, too big, not base64 or not a JPEG/PNG/WebP. */
export function phoneImage(raw: unknown): MessageImage | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  const data = raw.replace(/^data:image\/[a-z+.-]+;base64,/i, '').replace(/\s+/g, '')
  if (data.length > PHONE_IMAGE_MAX_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined
  const head = Buffer.from(data.slice(0, 24), 'base64')
  const type = SIGNATURES.find(([, is]) => is(head))?.[0]
  return type ? { mediaType: type, data } : undefined
}
