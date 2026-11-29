// Side chats on the store app (ADR 0082): conversations apart from the main chat, each with its own message log and
// its own history passed to the engine, listed in `state.threads`.
//
// How a side turn runs. Agentd holds ONE foreground turn (`#run`): steer, follow-up and abort reach it, and the main
// phone chat owns it. A side chat must not take that seat (a message typed in the main chat would steer the side turn,
// and the main chat's stop would stop it), so a side turn is a HIDDEN session — the same kind the proactive check and
// routines use (ADR 0069): it runs next to the main chat, takes none of the main chat's background-task reports, is
// not recorded for learning, and passes the same gate (its approvals become the same phone cards). It works in a
// hidden tab of its own when the session can give one (openSideTab), so it never drives the tab the main chat uses.
// Side turns run one at a time across all side chats (a queue), since they share one brain.
//
// Why not a background task session (ADR 0062)? Those are started by the brain from inside a turn, report back into
// the main chat, and have no conversation of their own to continue; a side chat is a conversation the person keeps.
// Their tasks still show on the panel's activity list (phone-panel.ts).
//
// The chat is the person's words, so it is kept sealed with the vault key in the daemon store (store.ts).
import type { Lang } from '@dool2/i18n'
import type { DaemonStreamEvent, PcToPhone, StoredMessage, ThreadSummary } from '@dool2/protocol'
import { previewText } from '@dool2/protocol'
import { codeHandLabel, workStatus } from '@dool2/protocol/rich'
import type { Agentd, AgentdEvent, ApprovalCard } from './agentd.js'
import { sideCopy } from './locales/side.js'
import type { DaemonStore } from './store.js'

/** The most side chats kept; creating one more drops the oldest idle one. */
export const SIDE_MAX = 30
/** Messages kept per side chat (the oldest go first). */
const MESSAGES_MAX = 200
/** Prior messages one side turn carries into the engine. */
const HISTORY_MAX = 20
/** The longest message the phone may send (as the main chat). */
const ASK_MAX = 4000

interface SideThread {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: StoredMessage[]
}

/** One finished or running side turn, for the panel's activity list. */
export interface SideTurnRecord {
  id: string
  threadId: string
  title: string
  status: 'running' | 'done' | 'error' | 'aborted'
  startedAt: number
  endedAt?: number
  summary?: string
}

export interface SideThreadsOptions {
  agentd: Agentd
  /** Send one message to every paired phone. */
  broadcast: (body: PcToPhone) => Promise<void>
  /** Push a new approval card (the phone link signs and resumes it as for the main chat). */
  announceApproval: (card: ApprovalCard) => Promise<void> | void
  /** The list changed (a chat was made, deleted, got busy or idle): the link resends its state. */
  onChange?: () => void
  store?: Pick<DaemonStore, 'sideThreads' | 'saveSideThread' | 'deleteSideThread'>
  lang?: Lang
  now?: () => number
  log?: (line: string) => void
}

export class SideThreads {
  readonly #o: SideThreadsOptions
  readonly #lang: Lang
  readonly #now: () => number
  readonly #threads = new Map<string, SideThread>()
  /** Side turns waiting their turn, in order. */
  readonly #queue: { threadId: string; text: string }[] = []
  /** The side turn running now. */
  #running: { threadId: string; abort: AbortController } | undefined
  readonly #turns: SideTurnRecord[] = []
  #seq = 0

  constructor(opts: SideThreadsOptions) {
    this.#o = opts
    this.#lang = opts.lang ?? 'ko'
    this.#now = opts.now ?? Date.now
    for (const t of opts.store?.sideThreads<SideThread>() ?? []) {
      if (t && typeof t.id === 'string' && Array.isArray(t.messages)) this.#threads.set(t.id, t)
    }
    // The big stop (ADR 0064) aborts the hidden run itself; this drops the queue so nothing starts after it.
    opts.agentd.addStopper(() => {
      const turn = this.#running !== undefined || this.#queue.length > 0
      this.#queue.length = 0
      this.#running?.abort.abort()
      return turn ? { turn } : undefined
    })
  }

  /** Whether an id is a side chat (else the message belongs to the main chat). */
  has(id: string | undefined): boolean {
    return id !== undefined && this.#threads.has(id)
  }

  /** The side chats as `state.threads` lists them, newest activity first. */
  summaries(): ThreadSummary[] {
    return [...this.#threads.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((t) => this.#summary(t))
  }

  /** One side chat and its messages (the `thread` reply), or undefined. */
  get(id: string): { thread: ThreadSummary; messages: StoredMessage[] } | undefined {
    const t = this.#threads.get(id)
    return t ? { thread: this.#summary(t), messages: [...t.messages] } : undefined
  }

  /** Make a new, empty side chat. Over the limit, the oldest idle one goes. */
  create(): ThreadSummary {
    while (this.#threads.size >= SIDE_MAX) {
      const oldest = [...this.#threads.values()]
        .filter((t) => !this.#busy(t.id))
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0]
      if (!oldest) break
      this.remove(oldest.id)
    }
    const at = new Date(this.#now()).toISOString()
    const id = `side-${this.#now().toString(36)}-${(++this.#seq).toString(36)}`
    const t: SideThread = {
      id,
      title: sideCopy(this.#lang).newChat,
      createdAt: at,
      updatedAt: at,
      messages: [],
    }
    this.#threads.set(id, t)
    this.#save(t)
    this.#o.onChange?.()
    return this.#summary(t)
  }

  /** Delete a side chat; a turn running or waiting in it stops. */
  remove(id: string): boolean {
    if (!this.#threads.delete(id)) return false
    for (let i = this.#queue.length - 1; i >= 0; i--)
      if (this.#queue[i]?.threadId === id) this.#queue.splice(i, 1)
    if (this.#running?.threadId === id) this.#running.abort.abort()
    this.#o.store?.deleteSideThread(id)
    this.#o.onChange?.()
    return true
  }

  /** The person wrote in a side chat: save it, then run it (or queue it behind the side turn running now). */
  async ask(id: string, raw: string): Promise<void> {
    const t = this.#threads.get(id)
    const text = String(raw ?? '').slice(0, ASK_MAX)
    if (!t || !text.trim()) return
    if (t.messages.length === 0 && t.title === sideCopy(this.#lang).newChat)
      t.title = previewText(text, 30) || t.title
    const user = this.#add(t, 'user', text)
    await this.#stream(id, { type: 'saved', message: user })
    this.#queue.push({ threadId: id, text })
    this.#o.onChange?.()
    if (!this.#running) await this.#drain()
  }

  /** Stop the side chat's running turn and drop what waits in it. */
  async cancel(id: string): Promise<void> {
    let changed = false
    for (let i = this.#queue.length - 1; i >= 0; i--)
      if (this.#queue[i]?.threadId === id) {
        this.#queue.splice(i, 1)
        changed = true
      }
    if (this.#running?.threadId === id) {
      this.#running.abort.abort()
      changed = true
    }
    if (changed) {
      await this.#stream(id, { type: 'end' })
      this.#o.onChange?.()
    }
  }

  /** Side turns, newest first (the panel's activity list). */
  turns(): SideTurnRecord[] {
    return [...this.#turns].reverse()
  }

  // --- running ---------------------------------------------------------------------------------------------------

  async #drain(): Promise<void> {
    for (let next = this.#queue.shift(); next; next = this.#queue.shift()) {
      const t = this.#threads.get(next.threadId)
      if (t) await this.#runTurn(t, next.text)
    }
  }

  async #runTurn(t: SideThread, text: string): Promise<void> {
    const abort = new AbortController()
    this.#running = { threadId: t.id, abort }
    const record: SideTurnRecord = {
      id: `st${++this.#seq}`,
      threadId: t.id,
      title: t.title,
      status: 'running',
      startedAt: this.#now(),
    }
    this.#turns.push(record)
    if (this.#turns.length > 20) this.#turns.shift()
    this.#o.onChange?.()
    // The conversation so far, without the message just added (the engine appends it after the history).
    const history = t.messages
      .slice(0, -1)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }))
      .slice(-HISTORY_MAX)
    const tab = await this.#o.agentd.openSideTab(t.id)
    let answer = ''
    let thinking = false
    let mapped: Promise<void> = Promise.resolve()
    const onEvent = (ev: AgentdEvent): void => {
      mapped = mapped
        .then(async () => {
          if (abort.signal.aborted) return
          const step = this.#stepFor(ev, () => {
            const was = thinking
            thinking = true
            return was
          })
          if (ev.type === 'text' && ev.text) {
            thinking = false
            answer += ev.text
            await this.#stream(t.id, { type: 'agent', event: { type: 'text', delta: ev.text } })
            return
          }
          if (step) {
            if (ev.type !== 'thinking' && !(ev.type === 'status' && ev.phase === 'thinking')) thinking = false
            await this.#stream(t.id, {
              type: 'agent',
              event: {
                type: 'tool',
                name: step.name ?? 'code',
                input: {},
                ...(step.title ? { title: step.title } : {}),
              },
            })
          }
          if (ev.type === 'approvalNeeded') await this.#o.announceApproval(ev.card)
        })
        .catch(() => {})
    }
    try {
      await this.#o.agentd.send(text, {
        history,
        hidden: true,
        signal: abort.signal,
        ...(tab ? { tab } : {}),
        onEvent,
      })
      record.status = abort.signal.aborted ? 'aborted' : 'done'
    } catch (err) {
      record.status = abort.signal.aborted ? 'aborted' : 'error'
      this.#o.log?.(`side chat turn failed: ${(err as Error).message}`)
    } finally {
      await tab?.close().catch(() => {})
    }
    await mapped
    record.endedAt = this.#now()
    if (!abort.signal.aborted && this.#threads.has(t.id)) {
      if (answer) {
        record.summary = previewText(answer, 140)
        const saved = this.#add(t, 'assistant', answer)
        await this.#stream(t.id, { type: 'saved', message: saved })
      }
      await this.#stream(t.id, { type: 'end' })
    }
    this.#running = undefined
    this.#o.onChange?.()
  }

  /** The work-line step one event shows, if any (same words as the main chat; no args, code or URL). */
  #stepFor(ev: AgentdEvent, wasThinking: () => boolean): { title?: string; name?: string } | undefined {
    switch (ev.type) {
      case 'thinking':
        return wasThinking() ? undefined : { title: workStatus('thinking', this.#lang) }
      case 'status':
        if (ev.phase === 'thinking')
          return wasThinking() ? undefined : { title: workStatus('thinking', this.#lang) }
        if (ev.phase === 'checking') return { title: workStatus('checking', this.#lang) }
        if (ev.phase === 'continuing') return { title: workStatus('continuing', this.#lang) }
        return { title: workStatus('compacting', this.#lang) }
      case 'tool_call': {
        const code =
          ev.args && typeof ev.args === 'object' && 'code' in ev.args
            ? (ev.args as { code?: unknown }).code
            : undefined
        if (typeof code === 'string') return { title: codeHandLabel(code, this.#lang).label }
        return { name: ev.name }
      }
      case 'approvalNeeded':
        return { title: workStatus('awaitingApproval', this.#lang) }
      case 'ask':
        return { title: workStatus('awaitingAnswer', this.#lang) }
      case 'handoff':
        return ev.state === 'start' ? { title: workStatus('handoff', this.#lang) } : undefined
      case 'blocked':
        return { title: workStatus('blocked', this.#lang) }
      default:
        return undefined
    }
  }

  // --- records -----------------------------------------------------------------------------------------------------

  #busy(id: string): boolean {
    return this.#running?.threadId === id || this.#queue.some((q) => q.threadId === id)
  }

  #summary(t: SideThread): ThreadSummary {
    const last = [...t.messages].reverse().find((m) => m.role === 'assistant')
    return {
      id: t.id,
      agent: 'claude',
      title: t.title,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      side: true,
      ...(this.#busy(t.id) ? { busy: true } : {}),
      ...(last ? { preview: previewText(last.text, 80) } : {}),
    }
  }

  #add(t: SideThread, role: StoredMessage['role'], text: string): StoredMessage {
    const at = new Date(this.#now()).toISOString()
    const m: StoredMessage = { id: `${t.id}-m${++this.#seq}`, threadId: t.id, role, text, createdAt: at }
    t.messages.push(m)
    if (t.messages.length > MESSAGES_MAX) t.messages.splice(0, t.messages.length - MESSAGES_MAX)
    t.updatedAt = at
    this.#save(t)
    return m
  }

  #save(t: SideThread): void {
    this.#o.store?.saveSideThread(t.id, t)
  }

  #stream(threadId: string, event: DaemonStreamEvent): Promise<void> {
    return this.#o.broadcast({ kind: 'stream', threadId, event })
  }
}
