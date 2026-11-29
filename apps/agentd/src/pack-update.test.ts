import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPackFromFiles, type SignedPack } from '@dool2/packs'
import { afterEach, describe, expect, it } from 'vitest'
import { PackUpdater, packFeedUrl, packOptionsFromEnv } from './pack-update.js'
import { openSkillLibrary, skillDirs } from './skills.js'

const tmp: string[] = []
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true })
})

function keypair(): { pub: string; priv: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}

const skill = (id: string, host: string): string =>
  `---\nname: ${id}\ndescription: test\nautoInject:\n  url: ["${host}/*"]\n---\nTips for ${host}.\n`

function makePack(priv: string, pack: number, files: Record<string, string>, minApp?: string): SignedPack {
  const enc = new TextEncoder()
  return buildPackFromFiles(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, enc.encode(v)])),
    priv,
    { name: 'skills', pack, ...(minApp ? { minApp } : {}) },
  )
}

function harness(official: { pub: string }, extra: { pub: string; official: boolean }[] = []) {
  const data = mkdtempSync(join(tmpdir(), 'dool2-packs-'))
  tmp.push(data)
  const dirs = skillDirs(data)
  const library = openSkillLibrary(dirs)
  let served: unknown
  const fetchFn = (async () =>
    new Response(JSON.stringify(served), { status: 200 })) as unknown as typeof fetch
  const updater = new PackUpdater({
    dirs,
    library,
    keys: [
      ...extra.map((k) => ({ pem: k.pub, official: k.official })),
      { pem: official.pub, official: true },
    ],
    fetch: fetchFn,
    appVersion: '0.9.0',
  })
  return { dirs, library, updater, serve: (p: unknown) => (served = p) }
}

describe('PackUpdater', () => {
  it('installs a verified pack, hot-reloads the library, and tags it official-pack', async () => {
    const k = keypair()
    const h = harness(k)
    h.serve(makePack(k.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') }))
    const r = await h.updater.check()
    expect(r).toMatchObject({ status: 'installed', pack: 100, official: true, written: 1 })
    expect(h.library.skills().find((s) => s.meta.id === 'example-a')?.meta.source).toBe('official-pack')
    expect(h.updater.installed()?.pack).toBe(100)
  })

  it('takes a newer pack as a full snapshot, and never an older or equal one', async () => {
    const k = keypair()
    const h = harness(k)
    h.serve(makePack(k.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') }))
    await h.updater.check()
    h.serve(makePack(k.priv, 200, { 'example-b/SKILL.md': skill('example-b', 'b.example.com') }))
    expect((await h.updater.check()).status).toBe('installed')
    const ids = h.library.skills().map((s) => s.meta.id)
    expect(ids).toContain('example-b')
    expect(ids).not.toContain('example-a')
    expect(existsSync(`${h.dirs.pack}.staging`)).toBe(false)

    h.serve(makePack(k.priv, 150, { 'example-c/SKILL.md': skill('example-c', 'c.example.com') }))
    expect(await h.updater.check()).toEqual({ status: 'current', pack: 200 })
    expect(h.library.skills().map((s) => s.meta.id)).not.toContain('example-c')
  })

  it('refuses a pack signed by an unknown key, and writes nothing', async () => {
    const k = keypair()
    const other = keypair()
    const h = harness(k)
    h.serve(makePack(other.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') }))
    const r = await h.updater.check()
    expect(r.status).toBe('refused')
    expect(existsSync(h.dirs.pack)).toBe(false)
    expect(h.updater.installed()).toBeUndefined()
  })

  it('refuses a tampered blob and a pack for a newer app', async () => {
    const k = keypair()
    const h = harness(k)
    const p = makePack(k.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') })
    p.blobs['example-a/SKILL.md'] = Buffer.from('changed').toString('base64')
    h.serve(p)
    expect((await h.updater.check()).status).toBe('refused')
    h.serve(makePack(k.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') }, '9.0.0'))
    expect((await h.updater.check()).status).toBe('refused')
  })

  it('puts a pack verified by a configured (non-official) key under user-local trust', async () => {
    const official = keypair()
    const org = keypair()
    const h = harness(official, [{ pub: org.pub, official: false }])
    h.serve(makePack(org.priv, 100, { 'example-a/SKILL.md': skill('example-a', 'a.example.com') }))
    expect(await h.updater.check()).toMatchObject({ status: 'installed', official: false })
    expect(h.library.skills().find((s) => s.meta.id === 'example-a')?.meta.source).toBe('user-local')
    expect(JSON.parse(readFileSync(join(h.dirs.packLocal, '..', 'pack-state.json'), 'utf8')).official).toBe(
      false,
    )
  })

  it('reports an unreachable feed and an off channel without throwing', async () => {
    const k = keypair()
    const data = mkdtempSync(join(tmpdir(), 'dool2-packs-'))
    tmp.push(data)
    const dirs = skillDirs(data)
    const library = openSkillLibrary(dirs)
    const down = new PackUpdater({
      dirs,
      library,
      keys: [{ pem: k.pub, official: true }],
      fetch: (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch,
    })
    expect((await down.check()).status).toBe('unreachable')
    const off = new PackUpdater({ dirs, library, channel: 'off' })
    expect(await off.check()).toEqual({ status: 'off' })
  })

  it('reads the channel from env and builds the feed URL', () => {
    expect(packOptionsFromEnv({})).toEqual({ channel: 'stable' })
    expect(
      packOptionsFromEnv({ DOOL2_PACK_CHANNEL: 'beta', DOOL2_PACK_URL: 'https://x.test/p.json' }),
    ).toEqual({
      channel: 'beta',
      url: 'https://x.test/p.json',
    })
    expect(packFeedUrl('stable')).toBe(
      'https://github.com/kuzvo-dev/dool2/releases/download/connectors/skills-pack.json',
    )
    expect(packFeedUrl('beta')).toMatch(/skills-pack-beta\.json$/)
  })
})
