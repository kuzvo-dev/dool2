// The life tabs over the v1-compat link (ADR 0081): a paired store app asks for `life`, changes a routine, pages the
// feed and pulls a file in chunks, all over real sealed envelopes.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryMemoryStore, scriptedBrain } from '@dool2/engine'
import type { PcToPhone, PhoneToPc } from '@dool2/protocol'
import { type Envelope, generateDevice, LINK_VERSION, linkKey, open, seal } from '@dool2/protocol/e2e'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { LegacyPhoneLink } from './legacy-phone.js'
import { PhoneLife } from './phone-life.js'
import { InMemoryRoutineStore, ProactiveRunner } from './routines.js'

const SECRET = 'pairing-secret-fixture-24bytes!'

describe('life tabs over the v1-compat link (ADR 0081)', () => {
  it('serves life, actions, feed pages and file chunks to a paired phone only', async () => {
    const pc = await generateDevice(true)
    const memory = new InMemoryMemoryStore()
    const agentd = new Agentd({ brain: scriptedBrain([]), bridges: makeFakeBridges(), memory })
    const runner = new ProactiveRunner({
      memory,
      routines: new InMemoryRoutineStore(),
      run: async () => 'NO_REPORT',
      notify: () => {},
    })
    const dir = join(mkdtempSync(join(tmpdir(), 'life-link-')), 'downloads')
    mkdirSync(dir)
    writeFileSync(join(dir, 'receipt.pdf'), 'PDF-BYTES')
    const life = new PhoneLife({ memory, routines: () => runner, fileDirs: [dir] })
    const outbox: Envelope[] = []
    const link = new LegacyPhoneLink({
      keys: pc,
      agentd,
      secret: SECRET,
      relayUrl: 'https://relay.example.com',
      life,
      send: (env) => outbox.push(env),
    })
    const phone = await generateDevice(false)
    const key = await linkKey(phone.boxPriv, pc.boxPub, [phone.id, pc.id])
    let seq = 0
    const up = async (body: PhoneToPc, pub?: string) =>
      link.handle(
        await seal(
          key,
          {
            v: LINK_VERSION,
            from: phone.id,
            to: pc.id,
            kind: body.kind,
            seq: ++seq,
            ...(pub ? { pub } : {}),
          },
          body,
        ),
      )
    const got = async () => Promise.all(outbox.map((e) => open<PcToPhone>(key, e)))

    // Before pairing: nothing is answered.
    await up({ kind: 'life' })
    expect(outbox).toHaveLength(0)
    await up({ kind: 'pair', secret: SECRET, signPub: phone.signPub, name: 'Phone' }, phone.boxPub)
    await up({ kind: 'life' })
    let msgs = await got()
    expect(msgs.some((m) => m.kind === 'life')).toBe(true)

    await up({
      kind: 'life-action',
      action: 'routine-create',
      title: 'Bills',
      prompt: 'Check my card bill',
      schedule: { kind: 'monthly', time: '09:00', day: 25 },
    })
    msgs = await got()
    const last = msgs.filter((m): m is Extract<PcToPhone, { kind: 'life' }> => m.kind === 'life').at(-1)
    expect(last?.state.routines.map((r) => r.prompt)).toEqual(['Check my card bill'])

    await up({
      kind: 'life-action',
      action: 'routine-create',
      title: 'x',
      prompt: 'x',
      schedule: { kind: 'every', minutes: 5 },
    })
    msgs = await got()
    expect(msgs.some((m) => m.kind === 'error')).toBe(true)

    await up({ kind: 'life-page', list: 'library', tab: 'files' })
    msgs = await got()
    const page = msgs.find(
      (m): m is Extract<PcToPhone, { kind: 'life-page'; list: 'library' }> =>
        m.kind === 'life-page' && m.list === 'library',
    )
    const file = page?.items[0]
    expect(file?.title).toBe('receipt.pdf')
    await up({ kind: 'file-chunk', id: file?.id as string, offset: 0 })
    msgs = await got()
    const chunk = msgs.find((m): m is Extract<PcToPhone, { kind: 'file-chunk' }> => m.kind === 'file-chunk')
    expect(Buffer.from(chunk?.data as string, 'base64').toString()).toBe('PDF-BYTES')
  })
})
