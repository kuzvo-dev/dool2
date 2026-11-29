// Proactive checks and routines (ADR 0069, rebuilding v1 ADR 0019 and 0025):
//
//   - The proactive check: once an hour, just after the hour, from 6 a.m. to 10 p.m. (the daemon's local time), the
//     `done` lines of the memory ledger that Dool2 looks after (`watch`, not ended) and whose next check has come — a
//     delivery arriving, a free-cancellation deadline, an announcement date — are looked at in a hidden session. The
//     person is told only when there is something to tell: a session that has nothing answers NO_REPORT and stays
//     silent. Watching is on by default only for what Dool2 itself did (memory.ts mergeEntry); the person turns it on
//     or off per line, or turns the whole check off.
//   - Routines: the person's own repeating requests, each an RRULE ("every weekday at 8:30") and a request. A due
//     routine runs in a hidden session at any hour, and says something only when there is something to say.
//
// A hidden session is a normal turn through the same gate (Agentd.send with `hidden`): an action that needs approval
// becomes a phone card as usual. Nothing here spends, sends or deletes on its own.

import { isoDay, type MemoryEntry, type MemoryStore } from '@dool2/engine'
import type { RoutinePatch, RoutinesBridge, RoutineView } from '@dool2/sandbox'

// --- RRULE (the subset people set from a schedule screen) -------------------------------------------------------

export type Freq = 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY'

export interface RRule {
  freq: Freq
  interval: number
  /** 0 = Sunday … 6 = Saturday. */
  byDay?: number[]
  byHour?: number[]
  byMinute?: number[]
  byMonthDay?: number[]
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

function nums(v: string, min: number, max: number): number[] | undefined {
  const out = v.split(',').map((x) => Number.parseInt(x, 10))
  if (out.length === 0 || out.some((n) => !Number.isInteger(n) || n < min || n > max)) return undefined
  return [...new Set(out)].sort((a, b) => a - b)
}

/**
 * Parse an RRULE (with or without the `RRULE:` prefix): FREQ (HOURLY, DAILY, WEEKLY, MONTHLY), INTERVAL, BYDAY,
 * BYHOUR, BYMINUTE, BYMONTHDAY. Anything else is refused with the reason, so a schedule never silently means something
 * else.
 */
export function parseRRule(text: string): { ok: true; rule: RRule } | { ok: false; reason: string } {
  const body = text.trim().replace(/^RRULE:/i, '')
  const parts = new Map<string, string>()
  for (const part of body.split(';')) {
    if (!part.trim()) continue
    const [k, v] = part.split('=')
    if (!k || v === undefined) return { ok: false, reason: `cannot read "${part}"` }
    parts.set(k.trim().toUpperCase(), v.trim().toUpperCase())
  }
  const freq = parts.get('FREQ')
  if (freq !== 'HOURLY' && freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY') {
    return { ok: false, reason: 'FREQ must be HOURLY, DAILY, WEEKLY or MONTHLY' }
  }
  const rule: RRule = { freq, interval: 1 }
  for (const [k, v] of parts) {
    if (k === 'FREQ') continue
    if (k === 'INTERVAL') {
      const n = Number.parseInt(v, 10)
      if (!Number.isInteger(n) || n < 1 || n > 365) return { ok: false, reason: 'INTERVAL must be 1-365' }
      rule.interval = n
    } else if (k === 'BYDAY') {
      const days = v.split(',').map((d) => DAYS.indexOf(d))
      if (days.some((d) => d < 0)) return { ok: false, reason: 'BYDAY takes MO,TU,WE,TH,FR,SA,SU' }
      rule.byDay = [...new Set(days)].sort()
    } else if (k === 'BYHOUR') {
      const h = nums(v, 0, 23)
      if (!h) return { ok: false, reason: 'BYHOUR takes 0-23' }
      rule.byHour = h
    } else if (k === 'BYMINUTE') {
      const m = nums(v, 0, 59)
      if (!m) return { ok: false, reason: 'BYMINUTE takes 0-59' }
      rule.byMinute = m
    } else if (k === 'BYMONTHDAY') {
      const d = nums(v, 1, 31)
      if (!d) return { ok: false, reason: 'BYMONTHDAY takes 1-31' }
      rule.byMonthDay = d
    } else {
      return {
        ok: false,
        reason: `${k} is not supported (FREQ, INTERVAL, BYDAY, BYHOUR, BYMINUTE, BYMONTHDAY are)`,
      }
    }
  }
  return { ok: true, rule }
}

const DAY_MS = 86_400_000

/** Whole local days between two times (by calendar date). */
function dayIndex(d: Date): number {
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}

/**
 * The first time strictly after `after` that the rule fires, in the daemon's local time. `anchor` (when the routine
 * was made) sets the phase of INTERVAL and the default minute/hour. Undefined if nothing fires within ~2 years.
 */
export function nextOccurrence(rule: RRule, after: number, anchor: number): number | undefined {
  const a = new Date(anchor)
  const minutes = rule.byMinute ?? [rule.freq === 'HOURLY' ? 0 : a.getMinutes()]
  const hours = rule.byHour ?? (rule.freq === 'HOURLY' ? [...Array(24).keys()] : [a.getHours()])
  const start = new Date(after)
  const anchorDay = dayIndex(a)
  const anchorWeek = Math.floor((anchorDay + 4) / 7) // weeks counted from a Sunday-aligned epoch
  const anchorMonth = a.getFullYear() * 12 + a.getMonth()
  for (let i = 0; i < 800; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    const di = dayIndex(day)
    if (rule.byDay && !rule.byDay.includes(day.getDay())) continue
    if (rule.byMonthDay && !rule.byMonthDay.includes(day.getDate())) continue
    if (rule.freq === 'DAILY' && (di - anchorDay) % rule.interval !== 0) continue
    if (rule.freq === 'WEEKLY') {
      if (!rule.byDay && day.getDay() !== a.getDay()) continue
      if ((Math.floor((di + 4) / 7) - anchorWeek) % rule.interval !== 0) continue
    }
    if (rule.freq === 'MONTHLY') {
      if (!rule.byMonthDay && !rule.byDay && day.getDate() !== a.getDate()) continue
      if ((day.getFullYear() * 12 + day.getMonth() - anchorMonth) % rule.interval !== 0) continue
    }
    for (const h of hours) {
      if (rule.freq === 'HOURLY' && rule.interval > 1) {
        const since = Math.round(
          (new Date(day.getFullYear(), day.getMonth(), day.getDate(), h).getTime() - anchor) / 3_600_000,
        )
        if (((since % rule.interval) + rule.interval) % rule.interval !== 0) continue
      }
      for (const m of minutes) {
        const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime()
        if (t > after) return t
      }
    }
  }
  return undefined
}

// --- routines store ------------------------------------------------------------------------------------------------

export interface Routine {
  id: string
  /** The RRULE as the person set it. */
  rrule: string
  /** What Dool2 should do each time, in the person's words. */
  prompt: string
  enabled: boolean
  createdAt: number
  nextRunAt?: number
  lastRunAt?: number
}

export interface RoutineStore {
  list(): Routine[]
  save(r: Routine): void
  remove(id: string): boolean
}

export class InMemoryRoutineStore implements RoutineStore {
  readonly #rows = new Map<string, Routine>()
  list(): Routine[] {
    return [...this.#rows.values()]
  }
  save(r: Routine): void {
    this.#rows.set(r.id, { ...r })
  }
  remove(id: string): boolean {
    return this.#rows.delete(id)
  }
}

// --- the runner ------------------------------------------------------------------------------------------------------

/** The word a hidden session answers when there is nothing to tell the person. */
export const NO_REPORT = 'NO_REPORT'

/** One thing worth telling the person, from the check or a routine. */
export interface ProactiveNote {
  source: 'check' | 'routine'
  /** The routine id, for a routine. */
  routineId?: string
  /** The done lines looked at, for the check. */
  lineIds?: string[]
  text: string
  at: number
}

/** Runs a hidden session and returns its final answer (Agentd.send with `hidden`). */
export type HiddenRunner = (message: string) => Promise<string>

export interface ProactiveOptions {
  memory: MemoryStore
  routines: RoutineStore
  run: HiddenRunner
  /** Something worth telling the person (a notification on the desktop and the phone). */
  notify: (note: ProactiveNote) => void
  now?: () => number
  /** The check runs from `from` to `to` o'clock, local time. Default 6-22. */
  hours?: { from: number; to: number }
  /** Whether the hourly check of done lines is on. Default true. */
  checkOn?: () => boolean
}

/** The hidden-session request for due done lines (model-facing English; the lines are data). */
export function checkPrompt(due: readonly MemoryEntry[], now: number, lastCheck: number | undefined): string {
  return [
    'This is Dool2’s scheduled look at things it did for the person. No one is waiting in the chat.',
    `Today is ${isoDay(now)}.${lastCheck !== undefined ? ` The last look was ${new Date(lastCheck).toISOString()}; skip places unlikely to have changed since.` : ''}`,
    'Due now:',
    ...due.map((e) => `- [${e.id}] ${e.what}: ${e.value}${e.source ? ` (at ${e.source})` : ''}`),
    'For each: look at where it is (the site, mail), then save the line again with memory op "save" (kind done, same what) with what is true now and the next time worth a look in `nextCheckAt`, or op "end" when it is over (delivered, canceled, completed). A line left as it is gets looked at again tomorrow.',
    `If there is nothing the person needs to know, answer exactly ${NO_REPORT}. Otherwise answer with only what they need to know, briefly, in their language.`,
  ].join('\n')
}

export function routinePrompt(r: Routine, now: number): string {
  return [
    `This is a routine the person set (${r.rrule}); no one is waiting in the chat. Today is ${isoDay(now)}.`,
    `Their request: ${r.prompt}`,
    `If there is nothing worth telling them this time, answer exactly ${NO_REPORT}. Otherwise answer with only what they need to know, briefly, in their language.`,
  ].join('\n')
}

/** Whether a hidden session's answer has something to tell. */
export function hasReport(answer: string): boolean {
  const t = answer.trim()
  return t.length > 0 && !t.toUpperCase().startsWith(NO_REPORT)
}

/**
 * The daemon routine (ADR 0069). `tick()` does whatever is due now; `start()` ticks every minute (routines can be set
 * to any minute) and the done-line check runs at most once per clock hour, from `hours.from` to `hours.to`.
 */
export class ProactiveRunner {
  readonly #o: ProactiveOptions
  readonly #now: () => number
  #lastCheck: number | undefined
  #lastCheckHour: number | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  #busy = false

  constructor(opts: ProactiveOptions) {
    this.#o = opts
    this.#now = opts.now ?? Date.now
  }

  /** Add a routine. Refuses an RRULE it cannot read, with the reason. */
  addRoutine(rrule: string, prompt: string): { ok: true; routine: Routine } | { ok: false; reason: string } {
    const parsed = parseRRule(rrule)
    if (!parsed.ok) return parsed
    if (!prompt.trim()) return { ok: false, reason: 'the routine needs a request' }
    const now = this.#now()
    const next = nextOccurrence(parsed.rule, now, now)
    const routine: Routine = {
      id: `r${now.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
      rrule: rrule.trim().replace(/^RRULE:/i, ''),
      prompt: prompt.trim(),
      enabled: true,
      createdAt: now,
      ...(next !== undefined ? { nextRunAt: next } : {}),
    }
    this.#o.routines.save(routine)
    return { ok: true, routine }
  }

  routines(): Routine[] {
    return this.#o.routines.list().sort((a, b) => a.createdAt - b.createdAt)
  }

  removeRoutine(id: string): boolean {
    return this.#o.routines.remove(id)
  }

  /** Change a routine's schedule, request or on/off (the schedule screen and the `routines` hand, ADR 0074). */
  updateRoutine(
    id: string,
    patch: RoutinePatch,
  ): { ok: true; routine: Routine } | { ok: false; reason: string } {
    const r = this.#o.routines.list().find((x) => x.id === id)
    if (!r) return { ok: false, reason: `no routine ${id}` }
    let rrule = r.rrule
    if (patch.rrule !== undefined) {
      const parsed = parseRRule(patch.rrule)
      if (!parsed.ok) return parsed
      rrule = patch.rrule.trim().replace(/^RRULE:/i, '')
    }
    if (patch.prompt !== undefined && !patch.prompt.trim())
      return { ok: false, reason: 'the routine needs a request' }
    const updated: Routine = {
      ...r,
      rrule,
      ...(patch.prompt !== undefined ? { prompt: patch.prompt.trim() } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    }
    const next = this.#next(updated, this.#now())
    if (next !== undefined) updated.nextRunAt = next
    this.#o.routines.save(updated)
    return { ok: true, routine: updated }
  }

  setRoutineEnabled(id: string, enabled: boolean): boolean {
    const r = this.#o.routines.list().find((x) => x.id === id)
    if (!r) return false
    const next = enabled ? this.#next(r, this.#now()) : r.nextRunAt
    this.#o.routines.save({ ...r, enabled, ...(next !== undefined ? { nextRunAt: next } : {}) })
    return true
  }

  /** The done lines the check would look at now. */
  dueLines(now = this.#now()): MemoryEntry[] {
    return this.#o.memory
      .list()
      .filter(
        (e) =>
          e.kind === 'done' && !e.ended && e.watch && e.nextCheckAt !== undefined && e.nextCheckAt <= now,
      )
  }

  /** Whether `now` is inside the check's hours. */
  daytime(now = this.#now()): boolean {
    const h = new Date(now).getHours()
    const { from, to } = this.#o.hours ?? { from: 6, to: 22 }
    return h >= from && h <= to
  }

  /** Do what is due now: the hourly check of done lines (in the day), then due routines. Returns what was told. */
  async tick(): Promise<ProactiveNote[]> {
    if (this.#busy) return []
    this.#busy = true
    const notes: ProactiveNote[] = []
    try {
      const now = this.#now()
      const hour = Math.floor(now / 3_600_000)
      if ((this.#o.checkOn?.() ?? true) && this.daytime(now) && this.#lastCheckHour !== hour) {
        this.#lastCheckHour = hour
        const due = this.dueLines(now)
        if (due.length > 0) {
          const answer = await this.#o.run(checkPrompt(due, now, this.#lastCheck)).catch(() => NO_REPORT)
          this.#lastCheck = now
          // A line the session left due is looked at again tomorrow, not every hour.
          const after = this.#now()
          for (const e of due) {
            const cur = this.#o.memory.list().find((x) => x.id === e.id)
            if (cur && !cur.ended && cur.nextCheckAt !== undefined && cur.nextCheckAt <= after) {
              this.#o.memory.upsert(
                {
                  kind: 'done',
                  what: cur.what,
                  value: cur.value,
                  ...(cur.source ? { source: cur.source } : {}),
                  nextCheckAt: after + DAY_MS,
                  by: cur.by,
                },
                after,
              )
            }
          }
          if (hasReport(answer)) {
            const note: ProactiveNote = {
              source: 'check',
              lineIds: due.map((e) => e.id),
              text: answer.trim(),
              at: after,
            }
            notes.push(note)
            this.#o.notify(note)
          }
        }
      }
      for (const r of this.#o.routines.list()) {
        if (!r.enabled || r.nextRunAt === undefined || r.nextRunAt > now) continue
        const answer = await this.#o.run(routinePrompt(r, now)).catch(() => NO_REPORT)
        const after = this.#now()
        const next = this.#next(r, after)
        this.#o.routines.save({ ...r, lastRunAt: after, ...(next !== undefined ? { nextRunAt: next } : {}) })
        if (hasReport(answer)) {
          const note: ProactiveNote = { source: 'routine', routineId: r.id, text: answer.trim(), at: after }
          notes.push(note)
          this.#o.notify(note)
        }
      }
    } finally {
      this.#busy = false
    }
    return notes
  }

  /** Tick every minute until stop(). */
  start(everyMs = 60_000): void {
    if (this.#timer) return
    this.#timer = setInterval(() => void this.tick(), everyMs)
    this.#timer.unref?.()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
  }

  #next(r: Routine, after: number): number | undefined {
    const parsed = parseRRule(r.rrule)
    return parsed.ok ? nextOccurrence(parsed.rule, after, r.createdAt) : undefined
  }
}

/** A HiddenRunner over a daemon: one hidden turn, its last text as the answer. */
export function hiddenRunner(agentd: {
  send(
    message: string,
    opts: { hidden: true },
  ): Promise<{ transcript: readonly { kind: string; text?: string }[] }>
}): HiddenRunner {
  return async (message) => {
    const r = await agentd.send(message, { hidden: true })
    const texts = r.transcript.flatMap((t) =>
      t.kind === 'text' && typeof t.text === 'string' ? [t.text] : [],
    )
    return texts.at(-1) ?? NO_REPORT
  }
}

/** A routine as the code hand sees it: times as ISO strings. */
export function routineView(r: Routine): RoutineView {
  return {
    id: r.id,
    rrule: r.rrule,
    prompt: r.prompt,
    enabled: r.enabled,
    ...(r.nextRunAt !== undefined ? { nextRunAt: new Date(r.nextRunAt).toISOString() } : {}),
    ...(r.lastRunAt !== undefined ? { lastRunAt: new Date(r.lastRunAt).toISOString() } : {}),
  }
}

/**
 * The `routines` hand of the code tool (ADR 0074) over the daemon's routines, the same API the schedule screen uses.
 * `runner` is read on every call, since the daemon may start its routines after the bridges are built; without one,
 * calls say routines are not running. The gate weighs add/update (act) and remove (delete) before they get here.
 */
export function makeRoutinesBridge(runner: () => ProactiveRunner | undefined): RoutinesBridge {
  const pro = (): ProactiveRunner => {
    const r = runner()
    if (!r) throw new Error('routines are not running in this session')
    return r
  }
  return {
    async list() {
      return pro().routines().map(routineView)
    },
    async add(routine) {
      const a =
        routine && typeof routine === 'object' ? routine : ({} as { rrule?: unknown; prompt?: unknown })
      const r = pro().addRoutine(String(a.rrule ?? ''), String(a.prompt ?? ''))
      if (!r.ok) throw new Error(`The routine was not added: ${r.reason}.`)
      return routineView(r.routine)
    },
    async update(id, patch) {
      const p = patch && typeof patch === 'object' ? patch : {}
      const r = pro().updateRoutine(String(id), {
        ...(typeof p.rrule === 'string' ? { rrule: p.rrule } : {}),
        ...(typeof p.prompt === 'string' ? { prompt: p.prompt } : {}),
        ...(typeof p.enabled === 'boolean' ? { enabled: p.enabled } : {}),
      })
      if (!r.ok) throw new Error(`The routine was not changed: ${r.reason}.`)
      return routineView(r.routine)
    },
    async remove(id) {
      if (!pro().removeRoutine(String(id)))
        throw new Error(`No routine ${String(id)} to delete; list() shows the ids.`)
    },
  }
}
