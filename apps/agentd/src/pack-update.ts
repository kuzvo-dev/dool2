// Signed skill packs arrive on their own (ADR 0039, ADR 0058). The daemon checks the release feed a minute after start
// and every 6 hours, verifies the pack (embedded official key, or DOOL2_PACK_KEY), refuses an older one, writes it into
// a fresh folder, swaps that folder in at once and reloads the skill library, so new skills apply from the next turn.
//
// The feed is one signed pack (`@dool2/packs` SignedPack JSON) published to the `connectors` release by
// .github/workflows/skill-packs.yml: `skills-pack.json` for everyone, `skills-pack-beta.json` for test PCs.
// Nothing is written unless verification passed (installPack keeps verify-before-write).

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type InstallResult,
  installPack,
  type PackInstaller,
  type PackKey,
  type PlannedFile,
  packKeys,
  type SignedPack,
} from '@dool2/packs'
import type { SkillDirs } from './skills.js'

/** Where packs are published (the `connectors` release; see .github/workflows/skill-packs.yml). */
export const DEFAULT_PACK_BASE = 'https://github.com/kuzvo-dev/dool2/releases/download/connectors'

/** Which feed to follow: everyone's, the test PCs', or none. */
export type PackChannel = 'stable' | 'beta' | 'off'

/** The feed URL for a channel. */
export function packFeedUrl(channel: Exclude<PackChannel, 'off'>, base: string = DEFAULT_PACK_BASE): string {
  return `${base.replace(/\/+$/, '')}/${channel === 'beta' ? 'skills-pack-beta.json' : 'skills-pack.json'}`
}

/** A pack is a few MB at most; anything larger is refused before it is parsed. */
const MAX_PACK_BYTES = 32 * 1024 * 1024
/** First check after start, then every 6 hours (ADR 0039). */
export const FIRST_CHECK_MS = 60_000
export const CHECK_EVERY_MS = 6 * 60 * 60_000

/** What the daemon remembers about the pack it took. */
export interface PackState {
  pack: number
  official: boolean
  installedAt: number
}

/** The outcome of one check. */
export type PackCheck =
  | { status: 'installed'; pack: number; official: boolean; written: number; skills: number }
  | { status: 'current'; pack: number }
  | { status: 'refused'; why: string }
  | { status: 'unreachable'; why: string }
  | { status: 'off' }

export interface PackUpdaterOptions {
  /** The data dir's skill folders (skills.ts skillDirs). */
  dirs: SkillDirs
  /** The library to reload after an install. */
  library: { reload(): number }
  /** stable (default), beta, or off. */
  channel?: PackChannel
  /** Override the feed URL (a mirror, a test server). */
  url?: string
  /** The app version, for the pack's minApp/maxApp window. Omitted -> no version gate. */
  appVersion?: string
  /** The keys to verify against. Default packKeys() (DOOL2_PACK_KEY, then the embedded official key). */
  keys?: readonly PackKey[]
  /** fetch seam for tests. */
  fetch?: typeof fetch
  now?: () => number
  log?: (line: string) => void
}

/** Read the channel and feed override from env (DOOL2_PACK_CHANNEL=stable|beta|off, DOOL2_PACK_URL). */
export function packOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): {
  channel: PackChannel
  url?: string
} {
  const c = env.DOOL2_PACK_CHANNEL
  const channel: PackChannel = c === 'beta' || c === 'off' ? c : 'stable'
  return { channel, ...(env.DOOL2_PACK_URL ? { url: env.DOOL2_PACK_URL } : {}) }
}

/** Checks the feed, installs a newer verified pack, and reloads the library. */
export class PackUpdater {
  readonly #o: PackUpdaterOptions
  #timer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<PackCheck> | undefined

  constructor(opts: PackUpdaterOptions) {
    this.#o = opts
  }

  get #statePath(): string {
    return join(dirname(this.#o.dirs.pack), 'pack-state.json')
  }

  /** The pack taken last, if any. */
  installed(): PackState | undefined {
    try {
      const s = JSON.parse(readFileSync(this.#statePath, 'utf8')) as PackState
      return typeof s.pack === 'number' ? s : undefined
    } catch {
      return undefined
    }
  }

  /** Check the feed once (concurrent calls share one check). */
  check(): Promise<PackCheck> {
    this.#running ??= this.#check().finally(() => {
      this.#running = undefined
    })
    return this.#running
  }

  async #check(): Promise<PackCheck> {
    const channel = this.#o.channel ?? 'stable'
    if (channel === 'off') return { status: 'off' }
    const url = this.#o.url ?? packFeedUrl(channel)
    let pack: SignedPack
    try {
      pack = await this.#download(url)
    } catch (err) {
      return { status: 'unreachable', why: (err as Error).message }
    }
    const number = pack?.manifest?.pack
    const installed = this.installed()
    if (installed && typeof number === 'number' && number <= installed.pack)
      return { status: 'current', pack: installed.pack }

    let target = ''
    const dirs = this.#o.dirs
    const installer: PackInstaller = {
      publicKeys: this.#o.keys ?? packKeys(),
      download: async () => new Uint8Array(),
      writeFiles: async (_root, files) => {
        // The root is chosen after verification: which key verified the pack decides how far it is trusted.
        writeFolder(target, files)
      },
    }
    // Verify with each key; the official key's packs go to `pack`, a configured key's to `pack-local`.
    let result: InstallResult = { ok: false, why: 'not verified' }
    for (const key of installer.publicKeys) {
      const k = typeof key === 'string' ? { pem: key, official: false } : key
      target = k.official ? dirs.pack : dirs.packLocal
      result = await installPack({ ...installer, publicKeys: [k] }, pack, target, {
        ...(this.#o.appVersion !== undefined ? { appVersion: this.#o.appVersion } : {}),
        ...(installed ? { installedPack: installed.pack } : {}),
      })
      if (result.ok) break
    }
    if (!result.ok) {
      this.#o.log?.(`skill pack from ${url} refused: ${result.why}`)
      return { status: 'refused', why: result.why }
    }
    // A pack that moved between trust levels must not leave its older copy behind in the other folder.
    rmSync(result.official ? dirs.packLocal : dirs.pack, { recursive: true, force: true })
    const skills = this.#o.library.reload()
    const state: PackState = {
      pack: result.pack,
      official: result.official,
      installedAt: (this.#o.now ?? Date.now)(),
    }
    mkdirSync(dirname(this.#statePath), { recursive: true })
    writeFileSync(this.#statePath, JSON.stringify(state))
    this.#o.log?.(`skill pack ${result.pack} installed (${result.written} files, ${skills} skills)`)
    return {
      status: 'installed',
      pack: result.pack,
      official: result.official,
      written: result.written,
      skills,
    }
  }

  async #download(url: string): Promise<SignedPack> {
    const res = await (this.#o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`feed answered ${res.status}`)
    const size = Number(res.headers.get('content-length') ?? 0)
    if (size > MAX_PACK_BYTES) throw new Error(`pack is ${size} bytes, over the ${MAX_PACK_BYTES} limit`)
    const text = await res.text()
    if (text.length > MAX_PACK_BYTES) throw new Error('pack is over the size limit')
    return JSON.parse(text) as SignedPack
  }

  /** Check a minute after start, then every 6 hours. Returns a stop function. */
  start(first: number = FIRST_CHECK_MS, every: number = CHECK_EVERY_MS): () => void {
    const run = (delay: number): void => {
      this.#timer = setTimeout(() => {
        void this.check()
          .then((r) => {
            if (r.status === 'unreachable') this.#o.log?.(`skill pack feed unreachable: ${r.why}`)
          })
          .finally(() => run(every))
      }, delay)
      this.#timer.unref?.()
    }
    if ((this.#o.channel ?? 'stable') !== 'off') run(first)
    return () => {
      if (this.#timer) clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }
}

/**
 * Write a full pack snapshot as the new folder in one switch: the files go into a sibling staging folder first, and
 * only a complete folder replaces the old one, so a turn never reads half a pack.
 */
function writeFolder(root: string, files: PlannedFile[]): void {
  const staging = `${root}.staging`
  const old = `${root}.old`
  rmSync(staging, { recursive: true, force: true })
  for (const f of files) {
    const abs = join(staging, ...f.path.split('/'))
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, f.bytes)
  }
  mkdirSync(staging, { recursive: true })
  rmSync(old, { recursive: true, force: true })
  try {
    renameSync(root, old)
  } catch {
    // No previous pack.
  }
  renameSync(staging, root)
  rmSync(old, { recursive: true, force: true })
}
