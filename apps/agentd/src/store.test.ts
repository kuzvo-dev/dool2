// The daemon store (store.ts): what the app shows as "saved" survives a restart — the paired device key, the v1 paired
// phones, the connected marks and the vault — in one SQLite file under an owner-only folder, with vault secrets sealed.

import { readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateDeviceKeyPair } from '@dool2/approvals'
import type { PhoneToPc } from '@dool2/protocol'
import {
  type DeviceKeys,
  exportDevice,
  generateDevice,
  importDevice,
  LINK_VERSION,
  linkKey,
  seal,
} from '@dool2/protocol/e2e'
import { makeFakeBridges } from '@dool2/sandbox'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { LegacyPhoneLink } from './legacy-phone.js'
import { openDaemonStore } from './store.js'
import { PersistentVault } from './vault-store.js'

const PASSWORD = 'SECRETpw-do-not-leak-98765'
const SECRET = 'pairing-secret-fixture-24bytes!'
const posix = process.platform !== 'win32'

let dir: string
beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'dool2-store-')), 'daemon')
})
afterEach(async () => {
  await rm(join(dir, '..'), { recursive: true, force: true })
})

describe('daemon store', () => {
  it('creates an owner-only folder, a 0600 database and a 0600 vault key file', async () => {
    const store = await openDaemonStore(dir)
    const vault = new PersistentVault(store)
    vault.upsertLogin({ site: 'naver.com', username: 'me', password: PASSWORD })
    store.close()
    if (posix) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(join(dir, 'daemon.sqlite')).mode & 0o777).toBe(0o600)
      expect(statSync(join(dir, 'vault.key')).mode & 0o777).toBe(0o600)
    }
  })

  it('keeps the vault across a restart, with secrets sealed on disk', async () => {
    let clock = 1_700_000_000_000
    const first = await openDaemonStore(dir)
    const vault = new PersistentVault(first, { now: () => clock })
    const id = vault.upsertLogin({ site: 'naver.com', username: 'me@naver.com', password: PASSWORD })
    clock += 5_000
    vault.reveal(id)
    first.close()

    // The password is not anywhere in the database file in the clear.
    expect(readFileSync(join(dir, 'daemon.sqlite')).includes(Buffer.from(PASSWORD))).toBe(false)

    const second = await openDaemonStore(dir)
    const again = new PersistentVault(second)
    expect(again.summaries()).toEqual([{ id, site: 'naver.com', username: 'me@naver.com', hasTotp: false }])
    expect(again.reveal(id)?.password).toBe(PASSWORD)
    expect(again.itemTimes(id)?.createdAt).toBe(1_700_000_000_000)
    // a deletion is saved too
    again.delete(id)
    second.close()
    const third = await openDaemonStore(dir)
    expect(new PersistentVault(third).summaries()).toHaveLength(0)
    third.close()
  })

  it('a different vault key cannot open the sealed secrets', async () => {
    const first = await openDaemonStore(dir)
    new PersistentVault(first).upsertLogin({ site: 'naver.com', username: 'me', password: PASSWORD })
    first.close()
    const wrong = await openDaemonStore(dir, { vaultKey: { key: () => Buffer.alloc(32, 7) } })
    expect(() => new PersistentVault(wrong)).toThrow()
    wrong.close()
  })

  it('keeps the paired device key, set through Agentd pairing', async () => {
    const device = generateDeviceKeyPair()
    const first = await openDaemonStore(dir)
    const agentd = new Agentd({
      brain: undefined as never,
      bridges: makeFakeBridges(),
      onDeviceKey: (pem) => first.saveDeviceKey(pem),
    })
    agentd.registerDevice(device.publicKeyPem)
    first.close()
    const second = await openDaemonStore(dir)
    expect(second.deviceKey()?.trim()).toBe(device.publicKeyPem.trim())
    second.close()
  })

  it('keeps the relay identity sealed, so phones paired before a restart still reach the same room', async () => {
    const keys = await generateDevice(true)
    const first = await openDaemonStore(dir)
    first.saveRelayDevice(await exportDevice(keys))
    first.close()
    const second = await openDaemonStore(dir)
    const stored = second.relayDevice<Awaited<ReturnType<typeof exportDevice>>>()
    if (!stored) throw new Error('expected a stored relay identity')
    expect((await importDevice(stored)).id).toBe(keys.id)
    second.close()
  })

  it('keeps v1 paired phones and connected marks across a restart of the phone link', async () => {
    const pc = await generateDevice(true)
    const first = await openDaemonStore(dir)
    const link = new LegacyPhoneLink({
      keys: pc,
      agentd: new Agentd({ brain: undefined as never, bridges: makeFakeBridges() }),
      secret: SECRET,
      relayUrl: 'https://relay.example.com',
      store: first,
      send: () => {},
    })
    const phone = await generateDevice(false)
    const key = await linkKey(phone.boxPriv, pc.boxPub, [phone.id, pc.id])
    const up = async (msg: PhoneToPc, seq: number, pub?: string) =>
      link.handle(
        await seal(
          key,
          { v: LINK_VERSION, from: phone.id, to: pc.id, kind: msg.kind, seq, ...(pub ? { pub } : {}) },
          msg,
        ),
      )
    await up({ kind: 'pair', secret: SECRET, signPub: phone.signPub, name: 'Test iPhone' }, 1, phone.boxPub)
    await up({ kind: 'connect', id: 'coupang', action: 'mark' }, 2)
    expect(link.paired()).toBe(true)
    first.close()

    const second = await openDaemonStore(dir)
    expect(second.phones().map((p) => p.id)).toEqual([phone.id])
    expect(second.connected()).toEqual(['coupang'])
    const reborn = new LegacyPhoneLink({
      keys: pc as DeviceKeys,
      agentd: new Agentd({ brain: undefined as never, bridges: makeFakeBridges() }),
      secret: 'another-secret-another-secret!!',
      relayUrl: 'https://relay.example.com',
      store: second,
      send: () => {},
    })
    expect(reborn.paired()).toBe(true)
    second.close()
  })
})
