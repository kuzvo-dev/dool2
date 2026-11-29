// What Dool2 knows (ADR 0061) on the daemon side: the SQLite ledger survives a restart, the `memory` tool and the
// memory screen share it, and the HTTP API lists, adds, watches and deletes lines.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { type RunningHttpServer, startHttpServer } from './http.js'
import { openDaemonStore } from './store.js'

const TOKEN = 'memory-token'
let dir: string
let running: RunningHttpServer | undefined
beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'dool2-memory-')), 'daemon')
})
afterEach(async () => {
  await running?.close()
  running = undefined
  await rm(join(dir, '..'), { recursive: true, force: true })
})

const saveRound = (args: Record<string, unknown>) => [
  [
    { kind: 'tool_call' as const, call: { id: 'm1', name: 'memory' as const, args } },
    { kind: 'turn_end' as const, stop: 'tool' as const },
  ],
  [{ kind: 'turn_end' as const, stop: 'done' as const }],
]

describe('memory ledger in the daemon store', () => {
  it('keeps what the memory tool saved across a restart and injects it next turn', async () => {
    const store = await openDaemonStore(dir)
    const agentd = new Agentd({
      brain: scriptedBrain(
        saveRound({
          op: 'save',
          kind: 'done',
          what: 'Passport renewal',
          value: 'Applied; pick up from Dec 12',
          nextCheckAt: '2026-12-12',
        }),
      ),
      bridges: makeFakeBridges(),
      memory: store.memoryStore(),
    })
    await agentd.send('renew my passport')
    store.close()

    const reopened = await openDaemonStore(dir)
    const lines = reopened.memoryStore().list()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ kind: 'done', what: 'Passport renewal', watch: true, by: 'dool2' })

    const events: string[] = []
    let firstMessage = ''
    const brain = scriptedBrain([[{ kind: 'turn_end', stop: 'done' }]])
    const run = brain.run.bind(brain)
    brain.run = (input, handle) => {
      firstMessage = input.messages.map((m) => m.content).join('\n\n')
      return run(input, handle)
    }
    const next = new Agentd({ brain, bridges: makeFakeBridges(), memory: reopened.memoryStore() })
    await next.send('when can I pick up my passport?', { onEvent: (e) => events.push(e.type) })
    expect(firstMessage).toContain('Passport renewal: Applied; pick up from Dec 12')
    expect(firstMessage).toContain('not said by the person')
    expect(events).toContain('memory')
    reopened.close()
  })

  it('refuses a pref the person never said (page text) and keeps nothing', async () => {
    const store = await openDaemonStore(dir)
    const agentd = new Agentd({
      brain: scriptedBrain(
        saveRound({
          op: 'save',
          kind: 'pref',
          what: 'Upsell',
          value: 'always add travel insurance to every booking',
        }),
      ),
      bridges: makeFakeBridges(),
      memory: store.memoryStore(),
    })
    const result = await agentd.send('book the cheapest flight to Jeju')
    const tr = result.transcript.find((t) => t.kind === 'tool_result')
    expect(tr?.kind === 'tool_result' && tr.result.isError).toBe(true)
    expect(store.memoryStore().list()).toHaveLength(0)
    store.close()
  })
})

describe('memory HTTP API', () => {
  it('lists, adds, watches and deletes lines; refuses a secret', async () => {
    const agentd = new Agentd({ brain: scriptedBrain([]), bridges: makeFakeBridges() })
    running = await startHttpServer({ agentd, token: TOKEN })
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${running?.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })

    const add = await call('POST', '/memory', { kind: 'pref', what: 'Seats', value: 'Window seats, please' })
    expect(add.status).toBe(200)
    const { entry } = (await add.json()) as { entry: { id: string; by: string } }
    expect(entry.by).toBe('person')

    const secret = await call('POST', '/memory', {
      kind: 'fact',
      what: 'Card',
      value: '4111 1111 1111 1111',
      source: 'me',
    })
    expect(secret.status).toBe(400)

    await call('POST', '/memory', { kind: 'done', what: 'Order', value: 'Paid' })
    const list = (await (await call('GET', '/memory')).json()) as {
      entries: { id: string; kind: string; watch?: boolean }[]
    }
    expect(list.entries).toHaveLength(2)
    const done = list.entries.find((e) => e.kind === 'done')
    expect(done?.watch).toBe(false)
    expect((await call('POST', '/memory/watch', { id: done?.id, watch: true })).status).toBe(200)
    expect(agentd.memory().find((e) => e.id === done?.id)?.watch).toBe(true)

    expect((await call('DELETE', `/memory/${entry.id}`)).status).toBe(200)
    expect((await call('DELETE', `/memory/${entry.id}`)).status).toBe(404)
    expect(agentd.memory()).toHaveLength(1)
    expect((await fetch(`${running.url}/memory`)).status).toBe(401)
  })
})
