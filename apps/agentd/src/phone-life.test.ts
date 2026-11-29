import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryMemoryStore } from '@dool2/engine'
import { FILE_CHUNK } from '@dool2/protocol'
import { describe, expect, it } from 'vitest'
import { PhoneLife, parseIdeas, rruleToSchedule, scheduleToRRule } from './phone-life.js'
import { InMemoryRoutineStore, ProactiveRunner } from './routines.js'

const NOW = Date.parse('2026-11-29T09:00:00Z')

function harness(answer = 'NO_REPORT') {
  const memory = new InMemoryMemoryStore()
  const root = mkdtempSync(join(tmpdir(), 'life-'))
  const downloads = join(root, 'downloads')
  const prints = join(root, 'prints')
  mkdirSync(downloads)
  mkdirSync(prints)
  const runs: string[] = []
  const run = async (m: string) => {
    runs.push(m)
    return answer
  }
  const runner = new ProactiveRunner({
    memory,
    routines: new InMemoryRoutineStore(),
    run,
    notify: () => {},
    now: () => NOW,
  })
  let watch = true
  const life = new PhoneLife({
    memory,
    routines: () => runner,
    tasks: () => [
      {
        id: 'bg1',
        kind: 'work',
        goal: 'Compare three phone plans',
        status: 'done',
        startedAt: NOW - 9_000,
        endedAt: NOW - 1_000,
      },
      { id: 'bg2', kind: 'work', goal: 'still going', status: 'running', startedAt: NOW },
    ],
    fileDirs: [downloads, prints],
    run,
    watch: { on: () => watch, set: (on) => (watch = on) },
    now: () => NOW,
  })
  return { life, memory, runner, downloads, prints, root, runs, watch: () => watch }
}

describe('the store app life tabs on v2 (ADR 0081)', () => {
  it('feed = proactive notes + finished background tasks + done ledger lines, newest first, paged', () => {
    const h = harness()
    h.memory.upsert({ kind: 'done', what: 'Passport renewal', value: 'Submitted', by: 'dool2' }, NOW - 5_000)
    h.memory.upsert({ kind: 'fact', what: '2025 income', value: '41,200,000', by: 'dool2' }, NOW - 4_000)
    h.life.addNote({ source: 'routine', routineId: 'r1', text: 'Rain tomorrow.\nTake an umbrella.', at: NOW })
    const s = h.life.state()
    expect(s.feed.map((f) => [f.kind, f.title])).toEqual([
      ['routine', 'Rain tomorrow.'],
      ['done', 'Compare three phone plans'],
      ['done', 'Passport renewal'],
    ])
    expect(s.feedDays?.at(-1)).toBe(2)
    expect(s.know?.map((k) => k.title).sort()).toEqual(['2025 income', 'Passport renewal'])
    const p1 = h.life.feedPage({ limit: 2 })
    expect(p1.items).toHaveLength(2)
    const p2 = h.life.feedPage({ before: p1.next as string, limit: 2 })
    expect(p2.items.map((f) => f.title)).toEqual(['Passport renewal'])
    expect(p2.next).toBeUndefined()
    expect(h.life.feedPage({ kinds: ['routine'] }).items).toHaveLength(1)
  })

  it('reactions and answers stick to the feed item', async () => {
    const h = harness()
    const note = h.life.addNote({ source: 'check', text: 'Your parcel arrives today.', at: NOW })
    await h.life.act({ action: 'feed-react', id: note.id, reaction: 'up' })
    expect(h.life.state().feed[0]?.reaction).toBe('up')
    await h.life.act({ action: 'feed-react', id: note.id })
    expect(h.life.state().feed[0]?.reaction).toBeUndefined()
    await h.life.act({ action: 'feed-answer', id: note.id, answer: 'yes' })
    expect(h.life.state().feed[0]?.answered).toBe('yes')
  })

  it('goals are the v2 routines: create from a schedule, toggle, run now, delete', async () => {
    const h = harness('It will rain at 3 pm.')
    let s = await h.life.act({
      action: 'routine-create',
      title: 'Weather',
      prompt: 'Tell me the weather every morning',
      schedule: { kind: 'daily', time: '08:30' },
    })
    const r = s.routines[0]
    expect(r?.schedule).toEqual({ kind: 'daily', time: '08:30' })
    expect(h.runner.routines()[0]?.rrule).toBe('FREQ=DAILY;BYHOUR=8;BYMINUTE=30')
    s = await h.life.act({ action: 'routine-toggle', id: r?.id as string, on: false })
    expect(s.routines[0]?.enabled).toBe(false)
    s = await h.life.act({ action: 'routine-run', id: r?.id as string })
    expect(s.routines[0]?.lastResult).toBe('It will rain at 3 pm.')
    expect(s.feed[0]?.kind).toBe('routine')
    await expect(
      h.life.act({
        action: 'routine-create',
        title: 't',
        prompt: 'p',
        schedule: { kind: 'once', at: '2026-12-01T09:00' },
      }),
    ).rejects.toThrow('schedule')
    await expect(h.life.act({ action: 'goal-step', id: 'x', index: 0, done: true })).rejects.toThrow(
      'no-plan',
    )
    s = await h.life.act({ action: 'routine-delete', id: r?.id as string })
    expect(s.routines).toHaveLength(0)
  })

  it('library: saved notes (cut in the list, whole by item) and soft delete', async () => {
    const h = harness()
    const long = 'x'.repeat(1_000)
    const s = await h.life.act({ action: 'library-save', title: 'Plan notes', body: long })
    const note = s.library.find((i) => i.kind === 'note')
    expect(note?.cut).toBe(true)
    expect(h.life.libraryItem(note?.id as string)?.body).toBe(long)
    expect(s.libraryCount).toEqual({ made: 1, files: 0 })
    await h.life.act({ action: 'library-delete', id: note?.id as string })
    expect(h.life.state().libraryCount?.made).toBe(0)
  })

  it('library files: only files directly in the Dool2 folders, sent in chunks, deleted into .trash', async () => {
    const h = harness()
    const big = Buffer.alloc(FILE_CHUNK + 10, 7)
    writeFileSync(join(h.downloads, 'bill.pdf'), big)
    writeFileSync(join(h.prints, '.hidden'), 'x')
    mkdirSync(join(h.downloads, 'sub'))
    writeFileSync(join(h.root, 'outside.txt'), 'secret outside')
    symlinkSync(join(h.root, 'outside.txt'), join(h.downloads, 'link.txt'))
    const files = h.life.libraryPage({ tab: 'files' }).items
    expect(files.map((f) => f.title)).toEqual(['bill.pdf'])
    expect(JSON.stringify(files)).not.toContain(h.root)
    const id = files[0]?.id as string
    const c1 = h.life.fileChunk(id, 0)
    expect(c1).toMatchObject({ size: big.length, name: 'bill.pdf', mime: 'application/pdf' })
    expect(Buffer.from(c1.data as string, 'base64')).toHaveLength(FILE_CHUNK)
    expect(Buffer.from(h.life.fileChunk(id, FILE_CHUNK).data as string, 'base64')).toHaveLength(10)
    expect(h.life.fileChunk('f0-bGluay50eHQ', 0).error).toBe('not-found') // link.txt
    expect(h.life.fileChunk('x', 0, '../outside.txt').error).toBe('not-found')
    expect(h.life.fileChunk('x', 0, 'downloads/bill.pdf').name).toBe('bill.pdf')
    await h.life.act({ action: 'library-delete', id })
    expect(existsSync(join(h.downloads, 'bill.pdf'))).toBe(false)
    expect(readdirSync(join(h.downloads, '.trash'))).toHaveLength(1)
    expect(h.life.libraryPage({ tab: 'files' }).items).toHaveLength(0)
  })

  it('memory, identity, watch and ideas', async () => {
    const h = harness('Order more coffee beans | You buy them every month\nnot an idea')
    let s = await h.life.act({ action: 'memory-add', text: 'Call me Minji' })
    expect(s.memory[0]).toMatchObject({ text: 'Call me Minji', source: 'user' })
    s = await h.life.act({ action: 'memory-delete', id: s.memory[0]?.id as string })
    expect(s.memory).toHaveLength(0)
    s = await h.life.act({ action: 'identity', userName: 'Minji', tone: 'buddy' })
    expect(s.identity).toEqual({ userName: 'Minji', tone: 'buddy' })
    s = await h.life.act({ action: 'watch', on: false })
    expect(s.watch?.on).toBe(false)
    await h.life.act({ action: 'ideas-refresh' })
    await new Promise((r) => setTimeout(r, 0))
    expect(h.life.state().ideas).toEqual([
      { text: 'Order more coffee beans', why: 'You buy them every month' },
    ])
    expect(h.runs.at(-1)).toContain('Do not act on anything')
  })
})

describe('schedules', () => {
  it('maps the app schedule to an RRULE and back', () => {
    for (const s of [
      { kind: 'daily', time: '08:30' },
      { kind: 'weekly', time: '19:00', days: [1, 3, 5] },
      { kind: 'monthly', time: '09:05', day: 25 },
      { kind: 'every', minutes: 120 },
    ] as const) {
      const rule = scheduleToRRule(s)
      expect(rule).toBeTruthy()
      expect(rruleToSchedule(rule as string)).toEqual(s)
    }
    expect(scheduleToRRule({ kind: 'every', minutes: 15 })).toBeUndefined()
    expect(rruleToSchedule('FREQ=DAILY;BYHOUR=8,20;BYMINUTE=0')).toBeUndefined()
  })

  it('reads idea lines', () => {
    expect(parseIdeas('1. `Book a dentist | It has been a year`\n- nothing here')).toEqual([
      { text: 'Book a dentist', why: 'It has been a year' },
    ])
  })
})
