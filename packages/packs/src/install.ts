/**
 * The install seam: where the daemon downloads a pack, verifies it and unpacks
 * it into the data dir so the extra skills sit next to the built-in ones.
 *
 * This module defines the contract only. The daemon supplies the network and
 * filesystem (`download`, `writeFiles`); the verification and the plan of what
 * to write are pure and live here, so the trust boundary (signature + sha256 +
 * version gate) is enforced in one place and is testable without a network or a
 * disk. The flow is always: download → {@link verifyPack} → {@link planInstall}
 * → write. A pack that fails verification is never written.
 */

import { createPublicKey } from 'node:crypto'
import {
  isSafePackPath,
  type PackVerifyResult,
  type SignedPack,
  unpackToFiles,
  type VerifyPackOptions,
  verifyPack,
} from './pack.js'

/**
 * The official pack-signing public key (ed25519), embedded in the app. Its private half lives only in the release
 * pipeline's secrets (ADR 0039). A pack verified with it is an `official-pack` for the skill loader.
 */
export const OFFICIAL_PACK_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZ7IbNgRJjx2T33/zqpMaXqRxekwnxEq+fS9u263RHu8=
-----END PUBLIC KEY-----
`

/** One key the installer accepts, and whether it is the official one. */
export interface PackKey {
  pem: string
  official: boolean
}

/**
 * The keys an installer verifies against: a key from `DOOL2_PACK_KEY` (env or config) first, when set, then the
 * embedded official key. A configured key lets a developer or an organization sign its own packs; packs it verifies
 * are not official. `DOOL2_PACK_KEY` is the signing key's name on the build side, so a private PEM is accepted too:
 * only its public half is derived and kept, and nothing here ever signs. A value that is not a usable key is ignored.
 */
export function packKeys(configured: string | undefined = process.env.DOOL2_PACK_KEY): PackKey[] {
  const keys: PackKey[] = []
  const value = configured?.trim()
  if (value) {
    try {
      const pem = createPublicKey(value).export({ type: 'spki', format: 'pem' }).toString()
      if (!samePem(pem, OFFICIAL_PACK_PUBLIC_KEY)) keys.push({ pem, official: false })
    } catch {
      // Not a PEM key; fall back to the official key only.
    }
  }
  keys.push({ pem: OFFICIAL_PACK_PUBLIC_KEY, official: true })
  return keys
}

/** One file the daemon should write, relative to the skills root in the data dir. */
export interface PlannedFile {
  /** Forward-slash path relative to the install root, e.g. `gov24/SKILL.md`. */
  path: string
  /** The file's bytes. */
  bytes: Uint8Array
}

/**
 * Turn a verified pack into the list of files to write. Call {@link verifyPack}
 * first; this assumes the pack already verified and just decodes its blobs.
 */
export function planInstall(pack: SignedPack): PlannedFile[] {
  const files = unpackToFiles(pack)
  const paths = Object.keys(files).sort()
  // verifyPack already refused unsafe paths; this guards a caller that skipped it.
  const unsafe = paths.find((p) => !isSafePackPath(p))
  if (unsafe !== undefined) throw new Error(`unsafe pack path: ${JSON.stringify(unsafe)}`)
  return paths.map((path) => ({ path, bytes: files[path] as Uint8Array }))
}

/**
 * The daemon-side interface for taking a pack. The daemon implements
 * `download` (HTTPS GET of the signed pack) and `writeFiles` (atomic write into
 * `<dataDir>/skills`). Implementations MUST call {@link verifyPack} with the
 * pinned public key, and MUST NOT write anything when verification fails.
 */
export interface PackInstaller {
  /**
   * The pinned public key(s) the installer verifies against (ed25519 PEM). Use {@link packKeys} for the configured
   * plus official keys; a bare PEM string list counts every key as official only if it equals the embedded key.
   */
  readonly publicKeys: readonly (string | PackKey)[]
  /** Download the signed pack bytes from an https URL. */
  download(url: string): Promise<Uint8Array>
  /** Write the planned files into the install root under the data dir. */
  writeFiles(root: string, files: PlannedFile[]): Promise<void>
}

/** The outcome of an install attempt. `official` = verified with the embedded official key. */
export type InstallResult =
  | { ok: true; written: number; pack: number; official: boolean; reloaded?: number }
  | { ok: false; why: string }

/** Options for {@link installPack}. */
export interface InstallOptions {
  /** Current app version, for the `minApp`/`maxApp` gate. */
  appVersion?: string
  /** The pack number already installed; an older pack is refused (no downgrade). */
  installedPack?: number
  /**
   * The skill library to reload once the files are written (e.g. `SkillLibrary` from `@dool2/skill-sdk/loader`), so
   * the new skills apply from the next turn without restarting the app.
   */
  library?: { reload(): number }
}

/**
 * Reference install flow built on a {@link PackInstaller}. Verifies against each
 * pinned public key, then writes. Kept here as the one correct ordering; the
 * daemon may inline it, but must keep verify-before-write.
 */
export async function installPack(
  installer: PackInstaller,
  pack: SignedPack,
  root: string,
  options: string | InstallOptions = {},
): Promise<InstallResult> {
  const opts: InstallOptions = typeof options === 'string' ? { appVersion: options } : options
  const verifyOpts: VerifyPackOptions = {}
  if (opts.appVersion !== undefined) verifyOpts.appVersion = opts.appVersion
  if (opts.installedPack !== undefined) verifyOpts.installedPack = opts.installedPack

  let last: PackVerifyResult = { ok: false, why: 'no public keys configured' }
  let official = false
  for (const key of installer.publicKeys) {
    const pem = typeof key === 'string' ? key : key.pem
    last = verifyPack(pack, pem, verifyOpts)
    if (last.ok) {
      official = typeof key === 'string' ? samePem(pem, OFFICIAL_PACK_PUBLIC_KEY) : key.official
      break
    }
  }
  if (!last.ok) return { ok: false, why: last.why }
  const files = planInstall(pack)
  await installer.writeFiles(root, files)
  const result: InstallResult = { ok: true, written: files.length, pack: pack.manifest.pack, official }
  if (opts.library) result.reloaded = opts.library.reload()
  return result
}

function samePem(a: string, b: string): boolean {
  return a.replace(/\s+/g, '') === b.replace(/\s+/g, '')
}
