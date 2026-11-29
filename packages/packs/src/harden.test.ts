import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  installPack,
  OFFICIAL_PACK_PUBLIC_KEY,
  type PackInstaller,
  type PlannedFile,
  packKeys,
  planInstall,
} from './install.js'
import { buildPackFromFiles, canonicalJson, isSafePackPath, type SignedPack, verifyPack } from './pack.js'

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}
const enc = (s: string) => new TextEncoder().encode(s)

/** Sign a hand-made manifest, the way a compromised or buggy signer could, to test the verifier's own checks. */
function signRaw(paths: string[], privateKey: string, pack = 5): SignedPack {
  const files = paths.map((path) => {
    const bytes = enc('x')
    return { path, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength }
  })
  const manifest = { format: 1 as const, pack, createdAt: '2026-11-29T00:00:00Z', files }
  const manifestSig = sign(null, Buffer.from(canonicalJson(manifest), 'utf8'), privateKey).toString('base64')
  const blobs = Object.fromEntries(paths.map((p) => [p, Buffer.from('x').toString('base64')]))
  return { alg: 'ed25519', manifest, manifestSig, blobs }
}

describe('pack path safety', () => {
  it('accepts plain relative paths and refuses escapes', () => {
    expect(isSafePackPath('coupang/SKILL.md')).toBe(true)
    expect(isSafePackPath('coupang/functions/orders.js')).toBe(true)
    for (const bad of [
      '../x',
      'a/../../x',
      '/etc/passwd',
      'C:/x',
      'c:x',
      'a\\b',
      'a//b',
      './a',
      'a/.',
      '',
      'a\u0000b',
    ]) {
      expect(isSafePackPath(bad)).toBe(false)
    }
  })

  it('refuses a signed manifest that names an unsafe path, before any write', async () => {
    const { privateKey, publicKey } = keypair()
    for (const bad of ['../evil/SKILL.md', '/abs/SKILL.md', 'a\\b.md']) {
      const pack = signRaw(['ok/SKILL.md', bad], privateKey)
      const r = verifyPack(pack, publicKey)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.why).toMatch(/unsafe path/)
      expect(() => planInstall(pack)).toThrow(/unsafe pack path/)
      const writes: PlannedFile[][] = []
      const installer: PackInstaller = {
        publicKeys: [publicKey],
        download: async () => new Uint8Array(),
        writeFiles: async (_root, files) => {
          writes.push(files)
        },
      }
      expect((await installPack(installer, pack, '/root')).ok).toBe(false)
      expect(writes).toHaveLength(0)
    }
  })
})

describe('downgrade refusal', () => {
  const { privateKey, publicKey } = keypair()
  const files = { 'a/SKILL.md': enc('---\nname: a\n---\n') }

  it('refuses a pack older than the installed one and allows the same or newer', () => {
    const old = buildPackFromFiles(files, privateKey, { pack: 100 })
    const r = verifyPack(old, publicKey, { installedPack: 200 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.why).toMatch(/downgrade/)
    expect(verifyPack(old, publicKey, { installedPack: 100 }).ok).toBe(true)
    expect(verifyPack(old, publicKey, { installedPack: 50 }).ok).toBe(true)
  })
})

describe('keys and hot reload', () => {
  it('uses DOOL2_PACK_KEY first (public or private PEM) and always keeps the official key', () => {
    const { privateKey, publicKey } = keypair()
    const fromPublic = packKeys(publicKey)
    expect(fromPublic.map((k) => k.official)).toEqual([false, true])
    expect(fromPublic[0]?.pem.replace(/\s+/g, '')).toBe(publicKey.replace(/\s+/g, ''))
    // A private PEM yields only its public half.
    const fromPrivate = packKeys(privateKey)
    expect(fromPrivate[0]?.pem).toContain('PUBLIC KEY')
    expect(fromPrivate[0]?.pem.replace(/\s+/g, '')).toBe(publicKey.replace(/\s+/g, ''))
    expect(packKeys('not a key').map((k) => k.official)).toEqual([true])
    expect(packKeys(undefined).map((k) => k.pem)).toEqual([OFFICIAL_PACK_PUBLIC_KEY])
  })

  it('installs with a configured key, marks it not official, and reloads the library', async () => {
    const { privateKey, publicKey } = keypair()
    const pack = buildPackFromFiles({ 'a/SKILL.md': enc('---\nname: a\n---\n') }, privateKey, { pack: 300 })
    let reloads = 0
    const written: string[] = []
    const installer: PackInstaller = {
      publicKeys: packKeys(publicKey),
      download: async () => new Uint8Array(),
      writeFiles: async (_root, files) => {
        written.push(...files.map((f) => f.path))
      },
    }
    const library = {
      reload() {
        reloads++
        return 7
      },
    }
    const r = await installPack(installer, pack, '/root', { installedPack: 200, library })
    expect(r).toEqual({ ok: true, written: 1, pack: 300, official: false, reloaded: 7 })
    expect(written).toEqual(['a/SKILL.md'])
    expect(reloads).toBe(1)

    // A replayed older pack is refused and nothing reloads.
    const older = buildPackFromFiles({ 'a/SKILL.md': enc('old') }, privateKey, { pack: 100 })
    const r2 = await installPack(installer, older, '/root', { installedPack: 300, library })
    expect(r2.ok).toBe(false)
    expect(reloads).toBe(1)
  })

  it('refuses a pack signed with an unknown key when only the official key is configured', async () => {
    const { privateKey } = keypair()
    const pack = buildPackFromFiles({ 'a/SKILL.md': enc('x') }, privateKey)
    const installer: PackInstaller = {
      publicKeys: packKeys(undefined),
      download: async () => new Uint8Array(),
      writeFiles: async () => {},
    }
    const r = await installPack(installer, pack, '/root')
    expect(r.ok).toBe(false)
  })
})
