// Proactive checks and routines (ADR 0069): RRULE reading, the next run, the hourly look at due done lines in the day
// that tells the person only when there is something to tell, routines, persistence and the HTTP API.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryMemoryStore, scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { type RunningHttpServer, startHttpServer } from './http.js'
import {
  hasReport,
  hiddenRunner,
  InMemoryRoutineStore,
  NO_REPORT,
  nextOccurrence,
  type ProactiveNote,
  ProactiveRunner,
  parseRRule,
} from './routines.js'
import { openDaemonStore } from './store.js'

const at = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
  new Date(y, mo - 1, d, h, mi).getTime()
const DAY = 86_400_000

function rule(text: string) {
  const r = parseRRule(text)
  if (!r.ok) throw new Error(r.reason)
  return r.rule
}

describe('RRULE', () => {
  it('reads the supported parts and refuses the rest with a reason', () => {
    expect(rule('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=8;BYMINUTE=30')).toEqual({
      freq: 'WEEKLY',
      interval: 1,
      byDay: [1, 3],
      byHour: [8],
      byMinute: [30],
    })
    const bad = parseRRule('FREQ=YEARLY')
    expect(bad.ok).toBe(false)
    const odd = parseRRule('FREQ=DAILY;COUNT=3')
    expect(!odd.ok && odd.reason).toContain('COUNT is not supported')
  })

  it('finds the next run in local time', () => {
    const anchor = at(2026, 11, 29, 9) // Sunday
    // Every day at 8:30 → tomorrow 8:30.
    expect(nextOccurrence(rule('FREQ=DAILY;BYHOUR=8;BYMINUTE=30'), anchor, anchor)).toBe(
      at(2026, 11, 30, 8, 30),
    )
    // Weekdays at 9:00 → Monday.
    expect(nextOccurrence(rule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0'), anchor, anchor)).toBe(
      at(2026, 11, 30, 9),
    )
    // Every other week on Sunday at 10 → today 10:00 (same week as the anchor), then two weeks later.
    const biweekly = rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;BYHOUR=10;BYMINUTE=0')
    expect(nextOccurrence(biweekly, anchor, anchor)).toBe(at(2026, 11, 29, 10))
    expect(nextOccurrence(biweekly, at(2026, 11, 29, 10), anchor)).toBe(at(2026, 12, 13, 10))
    // Hourly at :15.
    expect(nextOccurrence(rule('FREQ=HOURLY;BYMINUTE=15'), anchor, anchor)).toBe(at(2026, 11, 29, 9, 15))
    // The 1st of each month at 7:00.
    expect(nextOccurrence(rule('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=7;BYMINUTE=0'), anchor, anchor)).toBe(
      at(2026, 12, 1, 7),
    )
  })
})

function harness(now: { t: number }, answers: string[] = []) {
  const memory = new InMemoryMemoryStore()
  const prompts: string[] = []
  const notes: ProactiveNote[] = []
  const runner = new ProactiveRunner({
    memory,
    routines: new InMemoryRoutineStore(),
    run: async (p) => {
      prompts.push(p)
      return answers.shift() ?? NO_REPORT
    },
    notify: (n) => notes.push(n),
    now: () => now.t,
  })
  return { memory, prompts, notes, runner }
}

describe('the proactive check', () => {
  it('looks at due done lines Dool2 did, in the day, and tells only when there is something', async () => {
    const now = { t: at(2026, 12, 2, 9, 1) }
    const h = harness(now, [NO_REPORT, 'Your air fryer arrives today.'])
    h.memory.upsert(
      { kind: 'done', what: 'Air fryer order', value: 'Paid', nextCheckAt: at(2026, 12, 2, 8), by: 'dool2' },
      now.t - DAY,
    )
    h.memory.upsert(
      { kind: 'done', what: 'Gym signup', value: 'by me', nextCheckAt: at(2026, 12, 1), by: 'person' },
      now.t - DAY,
    )
    h.memory.upsert(
      { kind: 'done', what: 'Later', value: 'x', nextCheckAt: at(2026, 12, 9), by: 'dool2' },
      now.t - DAY,
    )
    expect(h.runner.dueLines().map((e) => e.what)).toEqual(['Air fryer order'])

    // First look: nothing to tell → silent; the line left due moves to tomorrow.
    expect(await h.runner.tick()).toEqual([])
    expect(h.prompts[0]).toContain('Air fryer order')
    expect(h.prompts[0]).toContain(NO_REPORT)
    expect(h.notes).toHaveLength(0)
    expect(h.memory.list().find((e) => e.what === 'Air fryer order')?.nextCheckAt).toBe(now.t + DAY)
    // Same hour: no second look.
    expect(await h.runner.tick()).toEqual([])
    expect(h.prompts).toHaveLength(1)

    // Next day, due again: this time there is news.
    now.t += DAY + 3_600_000
    const told = await h.runner.tick()
    expect(told.map((n) => n.text)).toEqual(['Your air fryer arrives today.'])
    expect(h.notes[0]?.source).toBe('check')
  })

  it('stays quiet at night and when turned off', async () => {
    const now = { t: at(2026, 12, 2, 23, 5) }
    const h = harness(now, ['news'])
    h.memory.upsert(
      { kind: 'done', what: 'Order', value: 'Paid', nextCheckAt: at(2026, 12, 2, 8), by: 'dool2' },
      now.t,
    )
    await h.runner.tick()
    expect(h.prompts).toHaveLength(0)
    const off = new ProactiveRunner({
      memory: h.memory,
      routines: new InMemoryRoutineStore(),
      run: async () => 'news',
      notify: () => {},
      now: () => at(2026, 12, 2, 10),
      checkOn: () => false,
    })
    expect(await off.tick()).toEqual([])
  })

  it('reads NO_REPORT however it is cased or followed', () => {
    expect(hasReport('NO_REPORT')).toBe(false)
    expect(hasReport('no_report — nothing new')).toBe(false)
    expect(hasReport('  ')).toBe(false)
    expect(hasReport('Delivered.')).toBe(true)
  })
})

describe('routines', () => {
  it('runs a due routine, schedules the next, and tells only when there is something', async () => {
    const now = { t: at(2026, 11, 29, 8, 0) }
    const h = harness(now, [NO_REPORT, 'Rain from 3 p.m. — take an umbrella.'])
    const added = h.runner.addRoutine(
      'FREQ=DAILY;BYHOUR=8;BYMINUTE=30',
      'Tell me if I need an umbrella today',
    )
    if (!added.ok) throw new Error(added.reason)
    expect(added.routine.nextRunAt).toBe(at(2026, 11, 29, 8, 30))
    expect(h.runner.addRoutine('FREQ=SECONDLY', 'x').ok).toBe(false)

    now.t = at(2026, 11, 29, 8, 31)
    await h.runner.tick()
    expect(h.prompts.at(-1)).toContain('umbrella')
    expect(h.notes).toHaveLength(0)
    expect(h.runner.routines()[0]?.nextRunAt).toBe(at(2026, 11, 30, 8, 30))

    now.t = at(2026, 11, 30, 8, 31)
    await h.runner.tick()
    expect(h.notes.map((n) => n.source)).toEqual(['routine'])
    expect(h.runner.setRoutineEnabled(added.routine.id, false)).toBe(true)
    now.t = at(2026, 12, 1, 8, 31)
    const before = h.prompts.length
    await h.runner.tick()
    expect(h.prompts.length).toBe(before)
  })
})

describe('hidden sessions over the daemon', () => {
  it('a hidden turn updates the ledger through the memory tool and leaves the conversation alone', async () => {
    const memory = new InMemoryMemoryStore()
    const due = at(2026, 12, 2, 8)
    memory.upsert(
      { kind: 'done', what: 'Air fryer order', value: 'Paid', nextCheckAt: due, by: 'dool2' },
      due - DAY,
    )
    const agentd = new Agentd({
      brain: scriptedBrain([
        [
          {
            kind: 'tool_call',
            call: {
              id: 'm1',
              name: 'memory',
              args: { op: 'end', what: 'Air fryer order', value: 'Delivered Dec 2' },
            },
          },
          { kind: 'turn_end', stop: 'tool' },
        ],
        [
          { kind: 'text', text: 'Your air fryer was delivered.' },
          { kind: 'turn_end', stop: 'done' },
        ],
      ]),
      bridges: makeFakeBridges(),
      memory,
    })
    const runner = new ProactiveRunner({
      memory: agentd.memoryLedger,
      routines: new InMemoryRoutineStore(),
      run: hiddenRunner(agentd),
      notify: () => {},
      now: () => at(2026, 12, 2, 10, 1),
    })
    const notes = await runner.tick()
    expect(notes[0]?.text).toBe('Your air fryer was delivered.')
    expect(memory.list()[0]).toMatchObject({ ended: true, value: 'Delivered Dec 2' })
    expect(agentd.running).toBe(false)
  })
})

describe('routines in the store and over HTTP', () => {
  let dir: string | undefined
  let running: RunningHttpServer | undefined
  afterEach(async () => {
    await running?.close()
    running = undefined
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('keeps routines and the check switch across a restart, and serves them', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dool2-routines-'))
    const store = await openDaemonStore(join(dir, 'daemon'))
    const runner = new ProactiveRunner({
      memory: store.memoryStore(),
      routines: store.routineStore(),
      run: async () => NO_REPORT,
      notify: () => {},
    })
    const agentd = new Agentd({ brain: scriptedBrain([]), bridges: makeFakeBridges() })
    running = await startHttpServer({ agentd, token: 't', proactive: runner })
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${running?.url}${path}`, {
        method,
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    const add = await call('POST', '/routines', {
      rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=18;BYMINUTE=0',
      prompt: 'Weekly spend summary',
    })
    expect(add.status).toBe(200)
    expect((await call('POST', '/routines', { rrule: 'FREQ=YEARLY', prompt: 'x' })).status).toBe(400)
    const list = (await (await call('GET', '/routines')).json()) as {
      routines: { id: string; prompt: string }[]
    }
    expect(list.routines.map((r) => r.prompt)).toEqual(['Weekly spend summary'])
    expect((await call('POST', '/proactive/tick')).status).toBe(200)
    store.setProactiveCheck(false)
    store.close()

    const again = await openDaemonStore(join(dir, 'daemon'))
    expect(
      again
        .routineStore()
        .list()
        .map((r) => r.prompt),
    ).toEqual(['Weekly spend summary'])
    expect(again.proactiveCheckOn()).toBe(false)
    expect(again.routineStore().remove(list.routines[0]?.id ?? '')).toBe(true)
    again.close()
  })
})

describe('the big stop', () => {
  it('stops a hidden session too', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const agentd = new Agentd({
      brain: {
        ...scriptedBrain([]),
        async *run() {
          await gate
          yield { kind: 'text', text: 'late news' }
          yield { kind: 'turn_end', stop: 'done' }
        },
      },
      bridges: makeFakeBridges(),
    })
    const hidden = agentd.send('look', { hidden: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(agentd.stopAll().tasks).toBe(1)
    release()
    expect((await hidden).stop).toBe('aborted')
  })
})
