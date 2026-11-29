// The store app's Feed, Ideas, Goals and Library tabs on v2 (ADR 0081). The installed app reads a v1 `LifeState`; this
// module builds it from what the v2 daemon really keeps, and applies the app's `life-action`s to the same places the
// PC and Dool2's own hands change:
//
//   - Feed: what Dool2 told the person on its own (routine and proactive-check results, kept here so they survive a
//     restart), background tasks that finished this session, and the `done` lines of the memory ledger (applications,
//     payments, bookings Dool2 did or confirmed). Reactions and answers are kept with the feed.
//   - Ideas: the app's own catalog (protocol/ideas.ts) plus a few suggestions a hidden session writes on request from
//     the memory ledger ([Find ideas]).
//   - Goals: the person's routines (ADR 0069/0074), the same ones the `routines` hand and the PC schedule change. v2
//     routines have no category or plan steps, so every one shows as a scheduled job.
//   - Library: notes the person saved from the phone ("made"), and the files Dool2 saved in its own folder: browser
//     downloads (`<data>/downloads`) and printed PDFs (`<data>/prints`) ("files"), sent in chunks. Only files directly in
//     those folders are listed or sent; a link, a sub-folder or a path that leaves them is refused. Deleting moves the
//     file to `.trash` in the same folder and hides a note, so a mistaken tap can be undone on the PC.
//
// Nothing secret is in a LifeState: the ledger refuses secrets before they are written (engine memory.ts), and files
// are the person's own downloads, sent only to the paired phone over the encrypted link.

import { randomBytes } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
} from 'node:fs'
import { basename, extname, join, sep } from 'node:path'
import type { MemoryStore } from '@dool2/engine'
import {
  type FeedItem,
  FILE_CHUNK,
  FILE_MAX,
  type Identity,
  type KnowItem,
  type LibraryItem,
  type LibraryTab,
  type LifeAction,
  type LifeState,
  type MemoryItem,
  type Routine as RoutineCard,
  type RoutineSchedule,
  type SuggestedIdea,
} from '@dool2/protocol'
import type { BackgroundTask } from './agentd.js'
import {
  type HiddenRunner,
  hasReport,
  type ProactiveNote,
  type ProactiveRunner,
  type Routine,
  routinePrompt,
} from './routines.js'

/** How a list is kept: rows of JSON by id, with a time to sort on. The daemon store implements it (store.ts). */
export interface LifeStore {
  lifeRows(list: 'feed' | 'library'): { id: string; at: number; data: string }[]
  saveLifeRow(list: 'feed' | 'library', id: string, at: number, data: string): void
  deleteLifeRow(list: 'feed' | 'library', id: string): void
  lifeSetting(key: string): string | undefined
  saveLifeSetting(key: string, value: string | undefined): void
}

/** The in-memory store (tests, a PC without a data folder). */
export class InMemoryLifeStore implements LifeStore {
  readonly #rows = {
    feed: new Map<string, { at: number; data: string }>(),
    library: new Map<string, { at: number; data: string }>(),
  }
  readonly #settings = new Map<string, string>()
  lifeRows(list: 'feed' | 'library') {
    return [...this.#rows[list]].map(([id, r]) => ({ id, ...r }))
  }
  saveLifeRow(list: 'feed' | 'library', id: string, at: number, data: string) {
    this.#rows[list].set(id, { at, data })
  }
  deleteLifeRow(list: 'feed' | 'library', id: string) {
    this.#rows[list].delete(id)
  }
  lifeSetting(key: string) {
    return this.#settings.get(key)
  }
  saveLifeSetting(key: string, value: string | undefined) {
    if (value === undefined) this.#settings.delete(key)
    else this.#settings.set(key, value)
  }
}

export interface PhoneLifeOptions {
  /** The memory ledger (agentd.memoryLedger). */
  memory: MemoryStore
  /** The routines runner, read at call time (it starts after the link). */
  routines?: () => ProactiveRunner | undefined
  /** Background tasks of this session (agentd.tasks()). */
  tasks?: () => BackgroundTask[]
  /** Where feed notes, library notes and small settings are kept. Defaults to memory only. */
  store?: LifeStore
  /** Folders whose files the Library lists (Dool2's downloads and prints). */
  fileDirs?: readonly string[]
  /** Runs one hidden session (ideas, a routine run now). Omitted -> those actions answer that they are not available. */
  run?: HiddenRunner
  /** The hourly proactive check on/off (the daemon store). */
  watch?: { on(): boolean; set(on: boolean): void }
  /** A routine run from the phone found something: tell the person the usual way. */
  notify?: (note: ProactiveNote) => void
  now?: () => number
}

/** How many items one page carries by default. */
const PAGE = 30
const FEED_KINDS = new Set<FeedItem['kind']>([
  'done',
  'routine',
  'saved',
  'goal',
  'connected',
  'suggest',
  'post',
])
const TEXT_MAX = 4_000
const TITLE_MAX = 60
const IDEAS_MAX = 5

/** Thrown by an action the app may show as is (it already reads `error` messages). */
export class LifeActionError extends Error {}

export class PhoneLife {
  readonly #o: PhoneLifeOptions
  readonly #store: LifeStore
  readonly #now: () => number
  readonly #listeners = new Set<() => void>()
  #ideasBusy = false

  constructor(opts: PhoneLifeOptions) {
    this.#o = opts
    this.#store = opts.store ?? new InMemoryLifeStore()
    this.#now = opts.now ?? Date.now
  }

  /** Called whenever the state the app shows changed (a new note, an action). */
  onChange(cb: () => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  #changed(): void {
    for (const cb of this.#listeners) {
      try {
        cb()
      } catch {}
    }
  }

  // --- feed ----------------------------------------------------------------------------------------------------------

  /** Keep a routine's or the proactive check's result in the feed (ADR 0075 already shows it in the chat). */
  addNote(note: ProactiveNote): FeedItem {
    const text = note.text.trim().slice(0, TEXT_MAX)
    const item: FeedItem = {
      id: `n${note.at.toString(36)}${randomBytes(3).toString('hex')}`,
      kind: note.source === 'routine' ? 'routine' : 'suggest',
      title: firstLine(text),
      body: text,
      ...(note.routineId ? { ref: note.routineId } : {}),
      at: new Date(note.at).toISOString(),
    }
    this.#store.saveLifeRow('feed', item.id, note.at, JSON.stringify(item))
    this.#changed()
    return item
  }

  /** Every feed item, newest first. */
  #feed(kinds?: readonly FeedItem['kind'][]): FeedItem[] {
    const marks = this.#json<Record<string, Pick<FeedItem, 'reaction' | 'answered'>>>('feed-marks') ?? {}
    const kept = this.#store.lifeRows('feed').flatMap((r) => parse<FeedItem>(r.data))
    const tasks = (this.#o.tasks?.() ?? [])
      .filter((t) => t.status !== 'running' && t.endedAt !== undefined)
      .map(
        (t): FeedItem => ({
          id: `t${t.id}`,
          kind: 'done',
          title: firstLine(t.goal),
          at: new Date(t.endedAt as number).toISOString(),
        }),
      )
    const done = this.#o.memory
      .list()
      .filter((e) => e.kind === 'done' && e.by === 'dool2')
      .map(
        (e): FeedItem => ({
          id: `m${e.id}`,
          kind: 'done',
          title: e.what.slice(0, TITLE_MAX),
          body: e.value,
          at: new Date(e.updatedAt).toISOString(),
        }),
      )
    return [...kept, ...tasks, ...done]
      .filter((f) => !kinds?.length || kinds.includes(f.kind))
      .map((f) => ({ ...f, ...(marks[f.id] ?? {}) }))
      .sort(byNewest)
  }

  feedPage(opts: { before?: string; limit?: number; kinds?: FeedItem['kind'][] } = {}): {
    items: FeedItem[]
    next?: string
  } {
    const kinds = (opts.kinds ?? []).filter((k) => FEED_KINDS.has(k))
    return page(this.#feed(kinds), opts.before, opts.limit)
  }

  /** Done items per day for the last 60 days, the last being today (this PC's time). */
  #feedDays(feed: readonly FeedItem[]): number[] {
    const days = new Array<number>(60).fill(0)
    const today = startOfDay(this.#now())
    for (const f of feed) {
      if (f.kind !== 'done') continue
      const ago = Math.round((today - startOfDay(Date.parse(f.at))) / 86_400_000)
      if (ago >= 0 && ago < 60) days[59 - ago] = (days[59 - ago] ?? 0) + 1
    }
    return days
  }

  // --- goals (routines) ----------------------------------------------------------------------------------------------

  #routines(): RoutineCard[] {
    const runner = this.#o.routines?.()
    if (!runner) return []
    const feed = this.#store.lifeRows('feed').flatMap((r) => parse<FeedItem>(r.data))
    return runner.routines().map((r) => routineCard(r, feed.filter((f) => f.ref === r.id).sort(byNewest)[0]))
  }

  // --- library -------------------------------------------------------------------------------------------------------

  #notes(): LibraryItem[] {
    return this.#store
      .lifeRows('library')
      .flatMap((r) => parse<LibraryItem>(r.data))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  }

  /** The files directly in Dool2's folders (no links, no sub-folders, nothing hidden), newest first. */
  #files(): (LibraryItem & { abs: string })[] {
    const out: (LibraryItem & { abs: string })[] = []
    for (const [i, dir] of (this.#o.fileDirs ?? []).entries()) {
      if (!existsSync(dir)) continue
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || name.endsWith('.crdownload')) continue
        const abs = join(dir, name)
        let st: ReturnType<typeof lstatSync>
        try {
          st = lstatSync(abs)
        } catch {
          continue
        }
        if (!st.isFile()) continue
        out.push({
          id: `f${i}-${Buffer.from(name).toString('base64url')}`,
          kind: 'file',
          title: name,
          body: '',
          path: `${basename(dir)}/${name}`,
          savedAt: new Date(st.mtimeMs).toISOString(),
          abs,
        })
      }
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  }

  libraryPage(opts: { before?: string; limit?: number; tab?: LibraryTab } = {}): {
    items: LibraryItem[]
    next?: string
  } {
    const list = opts.tab === 'files' ? this.#files().map(publicFile) : this.#notes().map(cut)
    return page(list, opts.before, opts.limit, (x) => x.savedAt)
  }

  libraryItem(id: string): LibraryItem | undefined {
    const file = this.#files().find((f) => f.id === id)
    if (file) return publicFile(file)
    return this.#notes().find((n) => n.id === id)
  }

  /**
   * One chunk of a library file. `id` names a listed file; `path` (a file link in an answer) must be one of those same
   * files by its folder/name. Anything else, a link, or a file over FILE_MAX is refused.
   */
  fileChunk(
    id: string,
    offset: number,
    path?: string,
  ): { size?: number; name?: string; mime?: string; data?: string; error?: string } {
    const files = this.#files()
    const file = path ? files.find((f) => f.path === path || f.abs === path) : files.find((f) => f.id === id)
    if (!file) return { error: 'not-found' }
    const dir = (this.#o.fileDirs ?? []).find((d) => file.abs.startsWith(d + sep))
    let real: string
    try {
      real = realpathSync(file.abs)
      if (!dir || !real.startsWith(realpathSync(dir) + sep) || !lstatSync(file.abs).isFile())
        return { error: 'not-found' }
    } catch {
      return { error: 'not-found' }
    }
    const size = lstatSync(real).size
    if (size > FILE_MAX) return { error: 'too-big' }
    const start = Math.max(0, Math.floor(offset))
    if (start > size) return { error: 'bad-offset' }
    const len = Math.min(FILE_CHUNK, size - start)
    const buf = Buffer.alloc(len)
    const fd = openSync(real, 'r')
    try {
      readSync(fd, buf, 0, len, start)
    } finally {
      closeSync(fd)
    }
    return { size, name: file.title, mime: mimeOf(file.title), data: buf.toString('base64') }
  }

  // --- state ---------------------------------------------------------------------------------------------------------

  state(): LifeState {
    const feed = this.#feed()
    const notes = this.#notes()
    const files = this.#files()
    const feedPage = page(feed, undefined, PAGE)
    const made = page(notes.map(cut), undefined, PAGE, (x) => x.savedAt)
    const filePage = page(files.map(publicFile), undefined, PAGE, (x) => x.savedAt)
    const ledger = this.#o.memory.list().sort((a, b) => b.updatedAt - a.updatedAt)
    const memory: MemoryItem[] = ledger
      .filter((e) => e.kind === 'pref')
      .map((e) => ({
        id: e.id,
        text: e.what === e.value ? e.value : `${e.what}: ${e.value}`,
        source: e.by === 'person' ? 'user' : 'doori',
        at: new Date(e.updatedAt).toISOString(),
      }))
    const know: KnowItem[] = ledger
      .filter((e) => e.kind === 'fact' || e.kind === 'done')
      .map((e) => ({
        id: e.id,
        kind: e.kind as 'fact' | 'done',
        title: e.what,
        value: e.value,
        ...(e.source ? { source: e.source } : {}),
        seenAt: new Date(e.seenAt).toISOString(),
        ...(e.nextCheckAt !== undefined ? { next: new Date(e.nextCheckAt).toISOString() } : {}),
        ...(e.kind === 'done' ? { state: e.ended ? ('done' as const) : ('open' as const) } : {}),
        updatedAt: new Date(e.updatedAt).toISOString(),
      }))
    const ideas = this.#json<{ ideas: SuggestedIdea[]; at: string }>('ideas')
    const identity = this.#json<Identity>('identity')
    const feedPrompt = this.#store.lifeSetting('feed-prompt')
    return {
      ...(identity ? { identity } : {}),
      ...(ideas ? { ideas: ideas.ideas, ideasAt: ideas.at } : {}),
      ...(this.#ideasBusy ? { ideasBusy: true } : {}),
      routines: this.#routines(),
      library: [...made.items, ...filePage.items],
      libraryNext: {
        ...(made.next ? { made: made.next } : {}),
        ...(filePage.next ? { files: filePage.next } : {}),
      },
      libraryCount: { made: notes.length, files: files.length },
      memory,
      know,
      feed: feedPage.items,
      ...(feedPage.next ? { feedNext: feedPage.next } : {}),
      feedDays: this.#feedDays(feed),
      ...(feedPrompt ? { feedPrompt } : {}),
      ...(this.#o.watch ? { watch: { on: this.#o.watch.on() } } : {}),
    }
  }

  // --- actions -------------------------------------------------------------------------------------------------------

  /** Apply one action from the app and return the new state. Refusals throw a LifeActionError with a short reason. */
  async act(a: LifeAction): Promise<LifeState> {
    switch (a.action) {
      case 'feed-react':
        this.#mark(String(a.id), a.reaction === 'up' || a.reaction === 'down' ? { reaction: a.reaction } : {})
        break
      case 'feed-answer':
        this.#mark(String(a.id), { answered: a.answer === 'yes' ? 'yes' : 'no' })
        break
      case 'feed-prompt':
        this.#store.saveLifeSetting(
          'feed-prompt',
          String(a.text ?? '')
            .trim()
            .slice(0, 500) || undefined,
        )
        break
      case 'library-save': {
        const body = String(a.body ?? '').slice(0, 20_000)
        if (!body.trim()) throw new LifeActionError('empty')
        const now = this.#now()
        const kind: LibraryItem['kind'] = ['note', 'link', 'product', 'place'].includes(String(a.itemKind))
          ? (a.itemKind as LibraryItem['kind'])
          : 'note'
        const item: LibraryItem = {
          id: `l${now.toString(36)}${randomBytes(3).toString('hex')}`,
          kind,
          title:
            String(a.title ?? '')
              .trim()
              .slice(0, TITLE_MAX) || firstLine(body),
          body,
          savedAt: new Date(now).toISOString(),
        }
        this.#store.saveLifeRow('library', item.id, now, JSON.stringify(item))
        break
      }
      case 'library-delete':
        this.#deleteLibrary(String(a.id))
        break
      case 'routine-create':
        this.#createRoutine(a)
        break
      case 'routine-toggle':
        if (!this.#runner().setRoutineEnabled(String(a.id), a.on === true))
          throw new LifeActionError('no-routine')
        break
      case 'routine-delete':
        if (!this.#runner().removeRoutine(String(a.id))) throw new LifeActionError('no-routine')
        break
      case 'routine-run':
        await this.#runRoutine(String(a.id))
        break
      case 'goal-step':
        // v2 routines have no plan steps (ADR 0081): nothing to tick.
        throw new LifeActionError('no-plan')
      case 'memory-add': {
        const text = String(a.text ?? '')
          .trim()
          .slice(0, 500)
        if (!text) throw new LifeActionError('empty')
        this.#o.memory.upsert(
          { kind: 'pref', what: text.slice(0, TITLE_MAX), value: text, by: 'person' },
          this.#now(),
        )
        break
      }
      case 'memory-delete':
      case 'know-delete':
        this.#o.memory.remove(String(a.id))
        break
      case 'recipe-delete':
        // Recipes are kept on the PC's memory screen; the store app does not list them (ADR 0081).
        throw new LifeActionError('not-here')
      case 'identity': {
        const cur = this.#json<Identity>('identity') ?? {}
        const next: Identity = {
          ...cur,
          ...(typeof a.userName === 'string' ? { userName: a.userName.trim().slice(0, 20) } : {}),
          ...(a.tone === 'warm' || a.tone === 'neat' || a.tone === 'buddy' ? { tone: a.tone } : {}),
          ...(a.length === 'short' || a.length === 'normal' || a.length === 'detail'
            ? { length: a.length }
            : {}),
        }
        this.#store.saveLifeSetting('identity', JSON.stringify(next))
        break
      }
      case 'ideas-refresh':
        void this.#refreshIdeas()
        break
      case 'watch':
        if (!this.#o.watch) throw new LifeActionError('not-here')
        this.#o.watch.set(a.on === true)
        break
      case 'watch-now':
        void this.#o.routines?.()?.tick()
        break
      default:
        throw new LifeActionError('unknown')
    }
    this.#changed()
    return this.state()
  }

  #runner(): ProactiveRunner {
    const r = this.#o.routines?.()
    if (!r) throw new LifeActionError('no-routines')
    return r
  }

  #createRoutine(a: Extract<LifeAction, { action: 'routine-create' }>): void {
    const prompt = String(a.prompt ?? '').trim() || String(a.title ?? '').trim()
    const rrule = a.schedule ? scheduleToRRule(a.schedule) : undefined
    if (!rrule) throw new LifeActionError('schedule')
    const r = this.#runner().addRoutine(rrule, prompt.slice(0, 1_000))
    if (!r.ok) throw new LifeActionError(r.reason)
  }

  async #runRoutine(id: string): Promise<void> {
    const runner = this.#runner()
    const r = runner.routines().find((x) => x.id === id)
    if (!r) throw new LifeActionError('no-routine')
    if (!this.#o.run) throw new LifeActionError('not-here')
    const answer = await this.#o.run(routinePrompt(r, this.#now())).catch(() => '')
    if (hasReport(answer)) {
      const note: ProactiveNote = { source: 'routine', routineId: r.id, text: answer.trim(), at: this.#now() }
      if (this.#o.notify) this.#o.notify(note)
      else this.addNote(note)
    }
  }

  #deleteLibrary(id: string): void {
    const file = this.#files().find((f) => f.id === id)
    if (file) {
      const dir = (this.#o.fileDirs ?? []).find((d) => file.abs.startsWith(d + sep))
      if (!dir) throw new LifeActionError('not-found')
      const trash = join(dir, '.trash')
      mkdirSync(trash, { recursive: true })
      renameSync(file.abs, join(trash, `${this.#now().toString(36)}-${file.title}`))
      return
    }
    if (!this.#notes().some((n) => n.id === id)) throw new LifeActionError('not-found')
    this.#store.deleteLifeRow('library', id)
  }

  #mark(id: string, mark: Pick<FeedItem, 'reaction' | 'answered'>): void {
    const marks = this.#json<Record<string, Pick<FeedItem, 'reaction' | 'answered'>>>('feed-marks') ?? {}
    const cur = { ...(marks[id] ?? {}) }
    if ('reaction' in mark || Object.keys(mark).length === 0) delete cur.reaction
    Object.assign(cur, mark)
    marks[id] = cur
    const keys = Object.keys(marks)
    for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete marks[k]
    this.#store.saveLifeSetting('feed-marks', JSON.stringify(marks))
  }

  /** A hidden session suggests a few requests from what the ledger knows; the app shows them on the Ideas tab. */
  async #refreshIdeas(): Promise<void> {
    if (!this.#o.run || this.#ideasBusy) return
    this.#ideasBusy = true
    this.#changed()
    try {
      const known = this.#o.memory
        .list()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 30)
        .map((e) => `- (${e.kind}) ${e.what}: ${e.value}`)
      const answer = await this.#o.run(ideasPrompt(known))
      const ideas = parseIdeas(answer)
      if (ideas.length)
        this.#store.saveLifeSetting(
          'ideas',
          JSON.stringify({ ideas, at: new Date(this.#now()).toISOString() }),
        )
    } catch {
      // Nothing new this time; the old ideas stay.
    } finally {
      this.#ideasBusy = false
      this.#changed()
    }
  }

  #json<T>(key: string): T | undefined {
    const raw = this.#store.lifeSetting(key)
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as T
    } catch {
      return undefined
    }
  }
}

// --- helpers ---------------------------------------------------------------------------------------------------------

function parse<T>(raw: string): T[] {
  try {
    return [JSON.parse(raw) as T]
  } catch {
    return []
  }
}

function firstLine(text: string): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line
}

function byNewest(a: { at: string; id: string }, b: { at: string; id: string }): number {
  return b.at.localeCompare(a.at) || b.id.localeCompare(a.id)
}

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** One page of a newest-first list. The cursor is `<time>|<id>` of the last item sent. */
function page<T extends { id: string }>(
  list: readonly T[],
  before: string | undefined,
  limit = PAGE,
  timeOf: (x: T) => string = (x) => (x as unknown as { at: string }).at,
): { items: T[]; next?: string } {
  const n = Math.min(Math.max(Math.floor(limit) || PAGE, 1), 100)
  let start = 0
  if (before) {
    const [t, id] = [before.slice(0, before.lastIndexOf('|')), before.slice(before.lastIndexOf('|') + 1)]
    const i = list.findIndex((x) => x.id === id && timeOf(x) === t)
    start = i >= 0 ? i + 1 : list.findIndex((x) => timeOf(x) < t)
    if (start < 0) start = list.length
  }
  const items = list.slice(start, start + n)
  const last = items.at(-1)
  return { items, ...(last && start + n < list.length ? { next: `${timeOf(last)}|${last.id}` } : {}) }
}

/** A list carries only the start of a note; life-item sends the whole. */
function cut(n: LibraryItem): LibraryItem {
  return n.body.length > 280 ? { ...n, body: `${n.body.slice(0, 280)}…`, cut: true } : n
}

function publicFile(f: LibraryItem & { abs: string }): LibraryItem {
  const { abs: _abs, ...rest } = f
  return rest
}

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.hwp': 'application/x-hwp',
}

function mimeOf(name: string): string {
  return MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
}

const DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** The app's schedule as an RRULE. `once` and minute intervals have no RRULE in v2 routines. */
export function scheduleToRRule(s: RoutineSchedule): string | undefined {
  const hm = (t: string) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t)
    if (!m) return undefined
    const h = Number(m[1])
    const mi = Number(m[2])
    return h <= 23 && mi <= 59 ? `BYHOUR=${h};BYMINUTE=${mi}` : undefined
  }
  switch (s.kind) {
    case 'daily': {
      const t = hm(s.time)
      return t ? `FREQ=DAILY;${t}` : undefined
    }
    case 'weekly': {
      const t = hm(s.time)
      const days = s.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      return t && days.length ? `FREQ=WEEKLY;BYDAY=${days.map((d) => DAY[d]).join(',')};${t}` : undefined
    }
    case 'monthly': {
      const t = hm(s.time)
      return t && s.day >= 1 && s.day <= 31 ? `FREQ=MONTHLY;BYMONTHDAY=${s.day};${t}` : undefined
    }
    case 'every':
      return s.minutes >= 60 && s.minutes % 60 === 0 ? `FREQ=HOURLY;INTERVAL=${s.minutes / 60}` : undefined
    default:
      return undefined
  }
}

/** A v2 RRULE as the app's schedule, when it has that shape (else the app shows only the next run). */
export function rruleToSchedule(rrule: string): RoutineSchedule | undefined {
  const p = new Map(
    rrule
      .replace(/^RRULE:/i, '')
      .split(';')
      .map((x) => x.split('=') as [string, string])
      .filter((x) => x.length === 2)
      .map(([k, v]) => [k.toUpperCase(), v.toUpperCase()]),
  )
  const freq = p.get('FREQ')
  const interval = Number(p.get('INTERVAL') ?? '1')
  const hours = p.get('BYHOUR')?.split(',')
  const mins = p.get('BYMINUTE')?.split(',')
  const time =
    hours?.length === 1 && (mins?.length ?? 1) === 1
      ? `${String(Number(hours[0])).padStart(2, '0')}:${String(Number(mins?.[0] ?? '0')).padStart(2, '0')}`
      : undefined
  if (freq === 'HOURLY' && !hours) return { kind: 'every', minutes: interval * 60 }
  if (!time || interval !== 1) return undefined
  if (freq === 'DAILY') return { kind: 'daily', time }
  if (freq === 'WEEKLY') {
    const days = (p.get('BYDAY') ?? '')
      .split(',')
      .map((d) => DAY.indexOf(d))
      .filter((d) => d >= 0)
    return days.length ? { kind: 'weekly', time, days } : undefined
  }
  if (freq === 'MONTHLY') {
    const day = Number(p.get('BYMONTHDAY'))
    return Number.isInteger(day) && day >= 1 ? { kind: 'monthly', time, day } : undefined
  }
  return undefined
}

function routineCard(r: Routine, last: FeedItem | undefined): RoutineCard {
  const schedule = rruleToSchedule(r.rrule)
  return {
    id: r.id,
    title: firstLine(r.prompt),
    prompt: r.prompt,
    ...(schedule ? { schedule } : {}),
    enabled: r.enabled,
    createdAt: new Date(r.createdAt).toISOString(),
    target: 'feed',
    ...(r.nextRunAt !== undefined ? { nextRunAt: new Date(r.nextRunAt).toISOString() } : {}),
    ...(r.lastRunAt !== undefined ? { lastRunAt: new Date(r.lastRunAt).toISOString() } : {}),
    ...(last?.body ? { lastResult: last.body } : {}),
  }
}

/** The hidden-session request for ideas (model-facing English; the ledger lines are data). */
function ideasPrompt(known: readonly string[]): string {
  return [
    'The person opened the Ideas tab of their phone and asked for a few ideas. No one is waiting in the chat.',
    'From what you know about them below, suggest up to 4 concrete things you could do for them now, each one line:',
    '`<the request, in their words and their language> | <one short reason>`. No other text.',
    'Do not act on anything; only suggest.',
    'What you know:',
    ...(known.length ? known : ['- (nothing yet: suggest generally useful first things)']),
  ].join('\n')
}

/** `request | why` lines from the hidden session's answer. */
export function parseIdeas(answer: string): SuggestedIdea[] {
  return answer
    .split('\n')
    .map((l) =>
      l
        .replace(/^[\s\-*\d.)`]+/, '')
        .replace(/`+$/, '')
        .trim(),
    )
    .flatMap((l) => {
      const i = l.indexOf('|')
      if (i <= 0) return []
      const text = l.slice(0, i).trim().slice(0, 200)
      const why = l
        .slice(i + 1)
        .trim()
        .slice(0, 120)
      return text ? [{ text, why }] : []
    })
    .slice(0, IDEAS_MAX)
}
