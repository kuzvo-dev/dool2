// The daemon's on-disk store: what the app shows people as "saved" must survive a restart. One SQLite file
// (node:sqlite, Node >= 24) under the daemon data folder, which is created owner-only (0700); the file itself is 0600.
// It holds:
//   - the paired phone device key (Agentd) and the v1 paired phones (LegacyPhoneLink): public keys only;
//   - the daemon's own relay identity, so phones paired before a restart still reach it (private keys, sealed);
//   - the services the person marked connected;
//   - what Dool2 knows (ADR 0061): the memory ledger — facts, done items, prefs. Never secrets: writes that look like
//     one are refused before they reach here (engine memory.ts);
//   - the vault items. Every secret (password, TOTP seed, PIN, card) is sealed with AES-256-GCM before it is written;
//     only non-secret fields (id, kind, site, username, label, policy, times) are stored in the clear.
//
// The vault key comes from a VaultKeyProvider. The repo has no OS keychain helper yet, so the default provider keeps a
// random 32-byte key in a 0600 file next to the database (`vault.key`). TODO(keychain): swap in a provider backed by
// the OS keychain (macOS Keychain / Windows DPAPI / libsecret), keeping the file provider only as the fallback.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type MemoryEntry, type MemoryStore, type MemoryWrite, mergeEntry, sameName } from '@dool2/engine'
import type { VaultItem } from '@dool2/vault'
import type { Routine, RoutineStore } from './routines.js'

/** Where the vault key comes from. The seam for an OS-keychain provider. */
export interface VaultKeyProvider {
  /** The 32-byte AES-256 key; created on first use. */
  key(): Buffer
}

/** The fallback provider: a random key in a 0600 file. TODO(keychain): prefer the OS keychain when a helper exists. */
export function fileVaultKeyProvider(path: string): VaultKeyProvider {
  return {
    key(): Buffer {
      if (existsSync(path)) {
        const raw = readFileSync(path)
        if (raw.length !== 32) throw new Error('vault key file is damaged (expected 32 bytes)')
        chmodSync(path, 0o600)
        return raw
      }
      const key = randomBytes(32)
      writeFileSync(path, key, { mode: 0o600, flag: 'wx' })
      return key
    },
  }
}

/** A v1 paired phone as stored: public keys and display data only (no private key ever exists on the PC). */
export interface StoredPhone {
  id: string
  name: string
  boxPub: string
  signPub: string
  approveKeys?: { plain: string; pay?: string }
  payConfirm?: boolean
  /** The store app's notification address (ADR 0042/0080): an FCM token and the phone-made key notifications are sealed with. */
  appPush?: { token: string; key: string }
}

/** Non-secret per-item times, kept with the vault item. */
export interface StoredItemTimes {
  createdAt: number
  lastUsedAt?: number
}

/** The subset of node:sqlite's DatabaseSync this module uses (so the import can stay lazy). */
interface Db {
  exec(sql: string): void
  prepare(sql: string): {
    run(...params: unknown[]): unknown
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
  }
  close(): void
}

export interface OpenStoreOptions {
  /** Override the vault key source (tests, or a future OS-keychain provider). Defaults to a 0600 key file. */
  vaultKey?: VaultKeyProvider
}

/**
 * Open (or create) the daemon store under `dataDir`. Creates the folder owner-only (0700) and the database file 0600.
 * node:sqlite is loaded lazily, so a runtime without it fails here with a clear error instead of at import time.
 */
export async function openDaemonStore(dataDir: string, opts: OpenStoreOptions = {}): Promise<DaemonStore> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  chmodSync(dataDir, 0o700)
  const file = join(dataDir, 'daemon.sqlite')
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file) as unknown as Db
  chmodSync(file, 0o600)
  return new DaemonStore(db, opts.vaultKey ?? fileVaultKeyProvider(join(dataDir, 'vault.key')))
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS phones (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS connected (service_id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS vault_items (
    id TEXT PRIMARY KEY,
    meta TEXT NOT NULL,
    secret BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS side_threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS life (list TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (list, id));
  CREATE TABLE IF NOT EXISTS memory (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    what TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`

/** The daemon store. Synchronous (node:sqlite is), small, and written through on every change. */
export class DaemonStore {
  readonly #db: Db
  readonly #keys: VaultKeyProvider
  #key: Buffer | undefined

  constructor(db: Db, keys: VaultKeyProvider) {
    this.#db = db
    this.#keys = keys
    db.exec(SCHEMA)
  }

  close(): void {
    this.#db.close()
  }

  // --- paired device key (Agentd) ----------------------------------------------------------------------------------

  deviceKey(): string | undefined {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get('deviceKey') as
      | { value: string }
      | undefined
    return row?.value
  }

  saveDeviceKey(pem: string): void {
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('deviceKey', pem)
  }

  /** Forget the paired device key (lost-phone recovery, ADR 0065). */
  clearDeviceKey(): void {
    this.#db.prepare('DELETE FROM kv WHERE key = ?').run('deviceKey')
  }

  /** The salted hash of the recovery code shown at first pairing (never the code itself). */
  recoveryCodeHash(): string | undefined {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get('recoveryCodeHash') as
      | { value: string }
      | undefined
    return row?.value
  }

  saveRecoveryCodeHash(hash: string | undefined): void {
    if (hash === undefined) {
      this.#db.prepare('DELETE FROM kv WHERE key = ?').run('recoveryCodeHash')
      return
    }
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('recoveryCodeHash', hash)
  }

  // --- the audit log (security events; never a secret) --------------------------------------------------------------

  appendAudit(entry: { at: number; kind: string } & Record<string, unknown>): void {
    this.#db.prepare('INSERT INTO audit (at, data) VALUES (?, ?)').run(entry.at, JSON.stringify(entry))
  }

  auditLog(): ({ at: number; kind: string } & Record<string, unknown>)[] {
    const rows = this.#db.prepare('SELECT data FROM audit ORDER BY seq').all() as { data: string }[]
    return rows.map((r) => JSON.parse(r.data) as { at: number; kind: string } & Record<string, unknown>)
  }

  // --- the daemon's relay identity (private keys, sealed like vault secrets) --------------------------------------

  /** The relay identity (exported JWKs) the paired phones know this PC by, opened. Undefined on first run. */
  relayDevice<T>(): T | undefined {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get('relayDevice') as
      | { value: string }
      | undefined
    return row ? (JSON.parse(this.#open(Buffer.from(row.value, 'base64'), 'relayDevice')) as T) : undefined
  }

  saveRelayDevice(exported: unknown): void {
    const sealed = this.#seal(JSON.stringify(exported), 'relayDevice').toString('base64')
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('relayDevice', sealed)
  }

  // --- small phone-facing settings (PC name, payment methods; ADR 0083) ---------------------------------------------

  /** A JSON setting kept under `setting:<name>` (never a secret), or undefined. */
  setting<T>(name: 'pcName' | 'payMethods' | 'payChoices'): T | undefined {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get(`setting:${name}`) as
      | { value: string }
      | undefined
    if (!row) return undefined
    try {
      return JSON.parse(row.value) as T
    } catch {
      return undefined
    }
  }

  saveSetting(name: 'pcName' | 'payMethods' | 'payChoices', value: unknown): void {
    if (value === undefined) {
      this.#db.prepare('DELETE FROM kv WHERE key = ?').run(`setting:${name}`)
      return
    }
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(`setting:${name}`, JSON.stringify(value))
  }

  // --- the store app's feed and library notes (phone-life.ts, ADR 0081) ----------------------------------------------

  lifeRows(list: 'feed' | 'library'): { id: string; at: number; data: string }[] {
    return this.#db.prepare('SELECT id, at, data FROM life WHERE list = ? ORDER BY at DESC').all(list) as {
      id: string
      at: number
      data: string
    }[]
  }

  saveLifeRow(list: 'feed' | 'library', id: string, at: number, data: string): void {
    this.#db
      .prepare(
        'INSERT INTO life (list, id, at, data) VALUES (?, ?, ?, ?) ON CONFLICT(list, id) DO UPDATE SET at = excluded.at, data = excluded.data',
      )
      .run(list, id, at, data)
  }

  deleteLifeRow(list: 'feed' | 'library', id: string): void {
    this.#db.prepare('DELETE FROM life WHERE list = ? AND id = ?').run(list, id)
  }

  /** A small non-secret setting the phone screens keep (feed marks, ideas, identity). */
  lifeSetting(key: string): string | undefined {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get(`life:${key}`) as
      | { value: string }
      | undefined
    return row?.value
  }

  saveLifeSetting(key: string, value: string | undefined): void {
    if (value === undefined) {
      this.#db.prepare('DELETE FROM kv WHERE key = ?').run(`life:${key}`)
      return
    }
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(`life:${key}`, value)
  }

  // --- v1 paired phones + connected marks (LegacyPhoneLink) --------------------------------------------------------

  phones(): StoredPhone[] {
    const rows = this.#db.prepare('SELECT data FROM phones ORDER BY rowid').all() as { data: string }[]
    return rows.map((r) => JSON.parse(r.data) as StoredPhone)
  }

  savePhone(phone: StoredPhone): void {
    const data = JSON.stringify({
      id: phone.id,
      name: phone.name,
      boxPub: phone.boxPub,
      signPub: phone.signPub,
      ...(phone.approveKeys ? { approveKeys: phone.approveKeys } : {}),
      ...(phone.payConfirm !== undefined ? { payConfirm: phone.payConfirm } : {}),
      ...(phone.appPush ? { appPush: { token: phone.appPush.token, key: phone.appPush.key } } : {}),
    })
    this.#db
      .prepare(
        'INSERT INTO phones (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
      )
      .run(phone.id, data)
  }

  deletePhone(id: string): void {
    this.#db.prepare('DELETE FROM phones WHERE id = ?').run(id)
  }

  connected(): string[] {
    const rows = this.#db.prepare('SELECT service_id FROM connected ORDER BY rowid').all() as {
      service_id: string
    }[]
    return rows.map((r) => r.service_id)
  }

  setConnected(serviceId: string, on: boolean): void {
    if (on) this.#db.prepare('INSERT OR IGNORE INTO connected (service_id) VALUES (?)').run(serviceId)
    else this.#db.prepare('DELETE FROM connected WHERE service_id = ?').run(serviceId)
  }

  // --- what Dool2 knows (ADR 0061) ----------------------------------------------------------------------------------

  /** The memory ledger over this store, as the engine's MemoryStore port. */
  memoryStore(): MemoryStore {
    const db = this.#db
    const list = (): MemoryEntry[] =>
      (db.prepare('SELECT data FROM memory ORDER BY updated_at DESC').all() as { data: string }[]).map(
        (r) => JSON.parse(r.data) as MemoryEntry,
      )
    return {
      list,
      upsert(write: MemoryWrite, now: number): MemoryEntry {
        const prev = list().find((e) => e.kind === write.kind && sameName(e.what, write.what))
        const entry = mergeEntry(prev, write, now, () => `m${randomBytes(6).toString('hex')}`)
        db.prepare(
          `INSERT INTO memory (id, kind, what, data, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, what = excluded.what, data = excluded.data,
           updated_at = excluded.updated_at`,
        ).run(entry.id, entry.kind, entry.what, JSON.stringify(entry), entry.updatedAt)
        return entry
      },
      remove(id: string): boolean {
        const had = db.prepare('SELECT 1 AS x FROM memory WHERE id = ?').get(id) !== undefined
        db.prepare('DELETE FROM memory WHERE id = ?').run(id)
        return had
      },
    }
  }

  // --- side chats on the phone (ADR 0082): the person's words, sealed with the vault key --------------------------

  sideThreads<T>(): T[] {
    const rows = this.#db.prepare('SELECT id, data FROM side_threads ORDER BY rowid').all() as {
      id: string
      data: string
    }[]
    const out: T[] = []
    for (const r of rows) {
      try {
        out.push(JSON.parse(this.#open(Buffer.from(r.data, 'base64'), `side:${r.id}`)) as T)
      } catch {
        // A row that does not open (another vault key) is skipped, never shown half.
      }
    }
    return out
  }

  saveSideThread(id: string, thread: unknown): void {
    const sealed = this.#seal(JSON.stringify(thread), `side:${id}`).toString('base64')
    this.#db
      .prepare(
        'INSERT INTO side_threads (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
      )
      .run(id, sealed)
  }

  deleteSideThread(id: string): void {
    this.#db.prepare('DELETE FROM side_threads WHERE id = ?').run(id)
  }

  // --- routines and the proactive check (ADR 0069) -----------------------------------------------------------------

  routineStore(): RoutineStore {
    const db = this.#db
    return {
      list: () =>
        (db.prepare('SELECT data FROM routines ORDER BY rowid').all() as { data: string }[]).map(
          (r) => JSON.parse(r.data) as Routine,
        ),
      save: (r: Routine) => {
        db.prepare(
          'INSERT INTO routines (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data',
        ).run(r.id, JSON.stringify(r))
      },
      remove: (id: string) => {
        const had = db.prepare('SELECT 1 AS x FROM routines WHERE id = ?').get(id) !== undefined
        db.prepare('DELETE FROM routines WHERE id = ?').run(id)
        return had
      },
    }
  }

  /** Whether the hourly proactive check is on. On unless the person turned it off. */
  proactiveCheckOn(): boolean {
    const row = this.#db.prepare('SELECT value FROM kv WHERE key = ?').get('proactiveCheck') as
      | { value: string }
      | undefined
    return row?.value !== 'off'
  }

  setProactiveCheck(on: boolean): void {
    this.#db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('proactiveCheck', on ? 'on' : 'off')
  }

  // --- vault items (secrets sealed at rest) ------------------------------------------------------------------------

  /** Every stored vault item with its secret opened, plus its times. Daemon-side only. */
  vaultItems(): { item: VaultItem; times: StoredItemTimes }[] {
    const rows = this.#db
      .prepare('SELECT meta, secret, created_at, last_used_at FROM vault_items ORDER BY rowid')
      .all() as { meta: string; secret: Uint8Array; created_at: number; last_used_at: number | null }[]
    return rows.map((r) => {
      const meta = JSON.parse(r.meta) as Omit<VaultItem, 'secret'>
      const secret = JSON.parse(this.#open(Buffer.from(r.secret), meta.id)) as VaultItem['secret']
      return {
        item: { ...meta, secret } as VaultItem,
        times: {
          createdAt: r.created_at,
          ...(r.last_used_at !== null ? { lastUsedAt: r.last_used_at } : {}),
        },
      }
    })
  }

  /** Replace the stored vault with exactly these items (one transaction). Secrets are sealed per item. */
  saveVault(items: readonly VaultItem[], times: (id: string) => StoredItemTimes | undefined): void {
    const insert = this.#db.prepare(
      'INSERT INTO vault_items (id, meta, secret, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
    )
    this.#db.exec('BEGIN')
    try {
      this.#db.exec('DELETE FROM vault_items')
      for (const item of items) {
        const { secret, ...meta } = item
        const t = times(item.id) ?? { createdAt: Date.now() }
        insert.run(
          item.id,
          JSON.stringify(meta),
          this.#seal(JSON.stringify(secret), item.id),
          t.createdAt,
          t.lastUsedAt ?? null,
        )
      }
      this.#db.exec('COMMIT')
    } catch (err) {
      this.#db.exec('ROLLBACK')
      throw err
    }
  }

  #vaultKey(): Buffer {
    this.#key ??= this.#keys.key()
    return this.#key
  }

  /** AES-256-GCM: 12-byte nonce | 16-byte tag | ciphertext. The item id is the AAD, so rows cannot be swapped. */
  #seal(plain: string, id: string): Buffer {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#vaultKey(), iv)
    cipher.setAAD(Buffer.from(id, 'utf8'))
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }

  #open(sealed: Buffer, id: string): string {
    const decipher = createDecipheriv('aes-256-gcm', this.#vaultKey(), sealed.subarray(0, 12))
    decipher.setAAD(Buffer.from(id, 'utf8'))
    decipher.setAuthTag(sealed.subarray(12, 28))
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')
  }
}

/** A Map that reports every set/delete, so a holder's collection is written through without touching its call sites. */
export class WriteThroughMap<K, V> extends Map<K, V> {
  readonly #onSet: (key: K, value: V) => void
  readonly #onDelete: (key: K) => void

  constructor(initial: Iterable<[K, V]>, onSet: (key: K, value: V) => void, onDelete: (key: K) => void) {
    super()
    for (const [k, v] of initial) super.set(k, v)
    this.#onSet = onSet
    this.#onDelete = onDelete
  }

  override set(key: K, value: V): this {
    super.set(key, value)
    this.#onSet?.(key, value)
    return this
  }

  override delete(key: K): boolean {
    const had = super.delete(key)
    if (had) this.#onDelete?.(key)
    return had
  }
}

/** A Set that reports every add/delete (see WriteThroughMap). */
export class WriteThroughSet<T> extends Set<T> {
  readonly #onChange: (value: T, on: boolean) => void

  constructor(initial: Iterable<T>, onChange: (value: T, on: boolean) => void) {
    super()
    for (const v of initial) super.add(v)
    this.#onChange = onChange
  }

  override add(value: T): this {
    const had = super.has(value)
    super.add(value)
    if (!had) this.#onChange?.(value, true)
    return this
  }

  override delete(value: T): boolean {
    const had = super.delete(value)
    if (had) this.#onChange?.(value, false)
    return had
  }
}
