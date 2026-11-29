// Side chats and the Dool2 panel on the store app (ADR 0082): side-threads.ts and phone-panel.ts over a real Agentd.
import type { Brain } from '@dool2/brains'
import { InMemoryMemoryStore } from '@dool2/engine'
import type { DaemonStreamEvent, PcToPhone } from '@dool2/protocol'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { panelView } from './phone-panel.js'
import { InMemoryRoutineStore, ProactiveRunner } from './routines.js'
import { SideThreads } from './side-threads.js'

/** A brain that answers with what it was told and how many earlier messages it saw. */
function echoBrain(seen: number[] = []): Brain {
  return {
    id: 'pi',
    label: 'echo',
    async ready() {
      return true
    },
    async *run(input) {
      const last = input.messages.at(-1)
      seen.push(input.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length)
      yield { kind: 'text', text: `echo: ${typeof last?.content === 'string' ? last.content : ''}` }
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

function gatedBrain(gate: Promise<void>, entered: () => void): Brain {
  return {
    id: 'pi',
    label: 'gated',
    async ready() {
      return true
    },
    async *run() {
      yield { kind: 'text', text: 'half' }
      entered()
      await gate
      yield { kind: 'turn_end', stop: 'done' }
    },
  }
}

function harness(brain: Brain, memory = new InMemoryMemoryStore()) {
  const agentd = new Agentd({ brain, bridges: makeFakeBridges(), level: 'ask', memory })
  const out: PcToPhone[] = []
  const saved = new Map<string, unknown>()
  let changes = 0
  const side = new SideThreads({
    agentd,
    broadcast: async (b) => {
      out.push(b)
    },
    announceApproval: () => {},
    onChange: () => {
      changes++
    },
    store: {
      sideThreads: <T>() => [...saved.values()] as T[],
      saveSideThread: (id, t) => saved.set(id, JSON.parse(JSON.stringify(t))),
      deleteSideThread: (id) => saved.delete(id),
    },
  })
  const events = (threadId: string): DaemonStreamEvent[] =>
    out.flatMap((m) => (m.kind === 'stream' && m.threadId === threadId ? [m.event] : []))
  return { agentd, side, out, saved, events, changes: () => changes }
}

describe('side chats (ADR 0082)', () => {
  it('a new chat is its own conversation, named by its first message and kept in the store', async () => {
    const seen: number[] = []
    const h = harness(echoBrain(seen))
    const t = h.side.create()
    expect(t.side).toBe(true)
    expect(t.title).toBe('새 대화')
    await h.side.ask(t.id, 'pick a gift for mom')
    await h.side.ask(t.id, 'under 50,000 won')
    const got = h.side.get(t.id)
    expect(got?.thread.title).toBe('pick a gift for mom')
    expect(got?.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'pick a gift for mom'],
      ['assistant', 'echo: pick a gift for mom'],
      ['user', 'under 50,000 won'],
      ['assistant', 'echo: under 50,000 won'],
    ])
    // The second turn carried the first exchange as history; the main chat saw none of it.
    expect(seen).toEqual([1, 3])
    expect(h.events(t.id).filter((e) => e.type === 'end')).toHaveLength(2)
    expect(h.events('main')).toHaveLength(0)
    // A restart reads it back from the store.
    const again = new SideThreads({
      agentd: h.agentd,
      broadcast: async () => {},
      announceApproval: () => {},
      store: {
        sideThreads: <T>() => [...h.saved.values()] as T[],
        saveSideThread: () => {},
        deleteSideThread: () => {},
      },
    })
    expect(again.get(t.id)?.messages).toHaveLength(4)
  })

  it('runs as a hidden session, so the main chat keeps its own turn seat', async () => {
    let enter!: () => void
    const entered = new Promise<void>((r) => (enter = r))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = harness(gatedBrain(gate, enter))
    const t = h.side.create()
    const run = h.side.ask(t.id, 'long job')
    await entered
    expect(h.agentd.running).toBe(false) // not the foreground turn: steer/abort of the main chat do not reach it
    expect(h.side.summaries()[0]?.busy).toBe(true)
    release()
    await run
    expect(h.side.summaries()[0]?.busy).toBeUndefined()
  })

  it('cancel stops the turn and drops its answer; delete removes the chat', async () => {
    let enter!: () => void
    const entered = new Promise<void>((r) => (enter = r))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = harness(gatedBrain(gate, enter))
    const t = h.side.create()
    const run = h.side.ask(t.id, 'stop me')
    await entered
    await h.side.cancel(t.id)
    release()
    await run
    expect(h.side.get(t.id)?.messages.map((m) => m.role)).toEqual(['user'])
    expect(h.side.turns()[0]?.status).toBe('aborted')
    expect(h.side.remove(t.id)).toBe(true)
    expect(h.side.get(t.id)).toBeUndefined()
    expect(h.saved.has(t.id)).toBe(false)
  })

  it('the big stop stops a side turn too', async () => {
    let enter!: () => void
    const entered = new Promise<void>((r) => (enter = r))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = harness(gatedBrain(gate, enter))
    const t = h.side.create()
    const run = h.side.ask(t.id, 'one')
    await entered
    expect(h.agentd.stopAll().turn).toBe(true)
    release()
    await run
    expect(h.side.turns()[0]?.status).toBe('aborted')
  })
})

describe('the Dool2 panel (ADR 0082)', () => {
  it('lists the routines, the memory ledger and recent side turns, with no secret fields', async () => {
    const memory = new InMemoryMemoryStore()
    const h = harness(echoBrain(), memory)
    h.agentd.remember({ kind: 'pref', what: 'coffee', value: 'oat latte', source: 'the person' })
    const runner = new ProactiveRunner({
      memory,
      routines: new InMemoryRoutineStore(),
      run: async () => 'NO_REPORT',
    })
    runner.addRoutine('FREQ=DAILY;BYHOUR=8;BYMINUTE=0', 'tell me the weather')
    h.agentd.useRoutines(runner)
    const t = h.side.create()
    await h.side.ask(t.id, 'hello')
    const p = panelView(h.agentd, h.side.turns())
    expect(p.upcoming.map((r) => r.prompt)).toEqual(['tell me the weather'])
    expect(p.upcoming[0]?.nextRunAt).toBeTruthy()
    expect(p.memory.map((m) => [m.what, m.value])).toEqual([['coffee', 'oat latte']])
    expect(p.activity.map((a) => [a.title, a.status])).toEqual([['hello', 'done']])
    expect(h.agentd.forget(p.memory[0]?.id as string)).toBe(true)
    expect(panelView(h.agentd).memory).toHaveLength(0)
  })
})
