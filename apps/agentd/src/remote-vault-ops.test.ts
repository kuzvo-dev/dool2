// Remote vault operations over the relay (S10/S11): the paired phone may read the masked list, but changing, deleting
// or revealing an item needs a fresh, single-use signature by the phone's secure-chip key over the exact request; a
// phone without a chip key is refused. Every such request is audit-logged without a secret.

import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import type { PcToPhone, PhoneToPc } from '@dool2/protocol'
import {
  type DeviceKeys,
  type Envelope,
  generateDevice,
  LINK_VERSION,
  linkKey,
  open,
  seal,
  signText,
} from '@dool2/protocol/e2e'
import { approveKeysSignText, vaultOpSignText } from '@dool2/protocol/link'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { LegacyPhoneLink, REMOTE_OPERATIONS } from './legacy-phone.js'
import { InMemoryVault } from './vault.js'

const SECRET = 'pairing-secret-fixture-24bytes!'
const PASSWORD = 'SECRETpw-do-not-leak-98765'

const spkiB64u = (pub: KeyObject): string => pub.export({ type: 'spki', format: 'der' }).toString('base64url')

class Phone {
  keys!: DeviceKeys
  private key!: Awaited<ReturnType<typeof linkKey>>
  private seq = 0
  readonly outbox: Envelope[] = []
  readonly plain = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  readonly pay = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

  constructor(
    private readonly link: LegacyPhoneLink,
    private readonly pcId: string,
    private readonly pcBoxPub: string,
  ) {}

  async init(): Promise<void> {
    this.keys = await generateDevice(false)
    this.key = await linkKey(this.keys.boxPriv, this.pcBoxPub, [this.keys.id, this.pcId])
  }

  async send(msg: PhoneToPc, pub?: string): Promise<void> {
    this.seq += 1
    const header = { v: LINK_VERSION, from: this.keys.id, to: this.pcId, kind: msg.kind, seq: this.seq }
    await this.link.handle(await seal(this.key, { ...header, ...(pub ? { pub } : {}) }, msg))
  }

  async pair(): Promise<void> {
    await this.send(
      { kind: 'pair', secret: SECRET, signPub: this.keys.signPub, name: 'Test' },
      this.keys.boxPub,
    )
  }

  async registerChipKeys(): Promise<void> {
    const at = Date.now()
    const keys = { plain: spkiB64u(this.plain.publicKey), pay: spkiB64u(this.pay.publicKey) }
    const sig = await signText(this.keys.signPriv, approveKeysSignText(keys, at))
    await this.send({ kind: 'approve-keys', plain: keys.plain, pay: keys.pay, at, sig })
  }

  signVault(
    op: 'set' | 'delete' | 'reveal',
    id: string,
    at: number,
    values: { username?: string; password?: string } = {},
    which: 'pay' | 'plain' = 'pay',
  ): string {
    const key = which === 'pay' ? this.pay.privateKey : this.plain.privateKey
    return createSign('SHA256')
      .update(vaultOpSignText(op, id, at, values))
      .sign(key)
      .toString('base64url')
  }

  async received(): Promise<PcToPhone[]> {
    return Promise.all(this.outbox.map((env) => open<PcToPhone>(this.key, env)))
  }
}

const of = <K extends PcToPhone['kind']>(msgs: PcToPhone[], kind: K): Extract<PcToPhone, { kind: K }>[] =>
  msgs.filter((m): m is Extract<PcToPhone, { kind: K }> => m.kind === kind)

async function setup(opts: { chip?: boolean } = {}) {
  const pc = await generateDevice(true)
  const vault = new InMemoryVault([], { accountPolicy: 'always' })
  const id = vault.upsertLogin({ site: 'naver.com', username: 'me@naver.com', password: PASSWORD })
  vault.unlock()
  const agentd = new Agentd({ brain: undefined as never, bridges: makeFakeBridges() })
  const link = new LegacyPhoneLink({
    keys: pc,
    agentd,
    secret: SECRET,
    relayUrl: 'https://relay.example.com',
    vault,
    send: (env) => phone.outbox.push(env),
  })
  const phone = new Phone(link, pc.id, pc.boxPub)
  await phone.init()
  await phone.pair()
  if (opts.chip !== false) await phone.registerChipKeys()
  phone.outbox.length = 0
  return { vault, phone, id }
}

describe('remote vault operations over the relay', () => {
  it('the allow-list marks vault writes, deletes and reveals as signed, and the masked list as paired-only', () => {
    expect(REMOTE_OPERATIONS['vault-set']).toBe('signed')
    expect(REMOTE_OPERATIONS['vault-delete']).toBe('signed')
    expect(REMOTE_OPERATIONS['vault-reveal']).toBe('signed')
    expect(REMOTE_OPERATIONS['vault-get']).toBe('paired')
  })

  it('reading the masked list needs no signature and carries no secret', async () => {
    const { phone } = await setup({ chip: false })
    await phone.send({ kind: 'vault-get' })
    const list = of(await phone.received(), 'vault').at(-1)
    expect(list?.entries).toHaveLength(1)
    expect(JSON.stringify(list)).not.toContain(PASSWORD)
  })

  it('unsigned set / delete / reveal are refused, even with the vault unlocked, and audit-logged', async () => {
    const { vault, phone, id } = await setup()
    await phone.send({ kind: 'vault-set', id, password: 'attacker-pw' })
    await phone.send({ kind: 'vault-delete', id })
    await phone.send({ kind: 'vault-reveal', id })
    expect(of(await phone.received(), 'vault-secret')).toHaveLength(0)
    expect(vault.reveal(id)?.password).toBe(PASSWORD)
    expect(vault.remoteAuditLog().map((e) => [e.op, e.ok, e.reason])).toEqual([
      ['set', false, 'bad-signature'],
      ['delete', false, 'bad-signature'],
      ['reveal', false, 'bad-signature'],
    ])
    expect(JSON.stringify(vault.remoteAuditLog())).not.toContain(PASSWORD)
  })

  it('a phone with no chip key cannot do them even with an otherwise valid-looking request', async () => {
    const { vault, phone, id } = await setup({ chip: false })
    const at = Date.now()
    await phone.send({ kind: 'vault-delete', id, at, sig: phone.signVault('delete', id, at) })
    expect(vault.find(id)).toBeDefined()
    expect(vault.remoteAuditLog().at(-1)?.reason).toBe('no-chip-key')
  })

  it('a chip-signed request runs once; a replay, a stale one, or one for other values is refused', async () => {
    const { vault, phone, id } = await setup()
    const at = Date.now()
    const sig = phone.signVault('set', id, at, { password: 'new-pw-1' })
    // signed for new-pw-1, sent with a different password -> refused
    await phone.send({ kind: 'vault-set', id, password: 'other-pw', at, sig })
    expect(vault.reveal(id)?.password).toBe(PASSWORD)
    await phone.send({ kind: 'vault-set', id, password: 'new-pw-1', at, sig })
    expect(vault.reveal(id)?.password).toBe('new-pw-1')
    // replay of the same signed request
    await phone.send({ kind: 'vault-set', id, password: 'new-pw-1', at, sig })
    const stale = Date.now() - 10 * 60_000
    await phone.send({ kind: 'vault-delete', id, at: stale, sig: phone.signVault('delete', id, stale) })
    expect(vault.find(id)).toBeDefined()
    expect(vault.remoteAuditLog().map((e) => e.ok)).toEqual([false, true, false, false])
  })

  it('reveal needs the chip signature AND the unlocked vault; signed + unlocked returns the secret to the phone', async () => {
    const { vault, phone, id } = await setup()
    const at = Date.now()
    await phone.send({ kind: 'vault-reveal', id, at, sig: phone.signVault('reveal', id, at) })
    expect(of(await phone.received(), 'vault-secret').at(-1)?.password).toBe(PASSWORD)

    vault.lock()
    const at2 = Date.now() + 1
    phone.outbox.length = 0
    await phone.send({ kind: 'vault-reveal', id, at: at2, sig: phone.signVault('reveal', id, at2) })
    expect(of(await phone.received(), 'vault-secret')).toHaveLength(0)
    expect(vault.remoteAuditLog().at(-1)?.reason).toBe('locked')
  })

  it('a chip-signed delete removes the item', async () => {
    const { vault, phone, id } = await setup()
    const at = Date.now()
    await phone.send({ kind: 'vault-delete', id, at, sig: phone.signVault('delete', id, at) })
    expect(vault.find(id)).toBeUndefined()
    expect(vault.remoteAuditLog().at(-1)).toMatchObject({ op: 'delete', ok: true, id })
  })
})
