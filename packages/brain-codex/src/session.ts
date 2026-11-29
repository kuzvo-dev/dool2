// A resident Codex program (ADR 0054 for Codex, after v1's app-server adapter): one `codex app-server` kept for a
// conversation segment. `thread/start` (or `thread/resume`, `thread/fork`) once per program, `turn/start` per message,
// `turn/steer` for a message typed while a turn runs, `turn/interrupt` for the stop button. The program, its Dool2
// tool server and the thread start once instead of on every message.
//
// Checked on Codex 0.172.0 against a local stand-in for the model (no real model call, no sign-in; fixtures/
// app-server-*.jsonl): two turns on one program; a `turn/steer` while the model is working is taken into the same
// turn (a `userMessage` item, then the model's next request carries it); a steer after the turn ended fails with "no
// active turn to steer"; `turn/interrupt` ends the running turn within a few ms with `turn/completed` status
// `interrupted`, and the same program takes the next `turn/start`. v1 checked `thread/resume` and `thread/fork` on
// 0.169.0 the same way; the v2 schema of 0.172.0 keeps both.
//
// The official CLI runs unmodified. Dool2 never handles its sign-in or tokens: a token-refresh request from the
// program is refused, and the program reads its own sign-in as it does for the person.

import type { CliStreamProcess, McpBinding, SessionMcp, SpawnCliStream } from '@dool2/brain-cli-util'
import type { BrainMetric, MessageImage, ToolHandler, TurnEvent } from '@dool2/core'
import { CodexAppMapper } from './appmap.js'
import type { CodexPolicyViolation } from './parse.js'
import { JsonRpcClient } from './rpc.js'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/** How long a program may sit without a message before it is ended. The next message starts it again (resume). */
export const CODEX_IDLE_MS = 30 * 60_000
/** After a stop, how long the turn may take to end before the program is ended. */
export const CODEX_INTERRUPT_GRACE_MS = 5_000

/** What a thread is started with. Read at every program start, so a restart takes the current instructions. */
export interface CodexThreadSettings {
  /** Dool2's system prompt, as the thread's developer instructions (Codex keeps its own base instructions). */
  developerInstructions: string
  /** The model to start the thread on, when one is configured. */
  model?: string
  /** Per-thread config overrides (dotted keys), e.g. turning off the person's own MCP servers. */
  config?: Record<string, unknown>
}

export interface CodexSessionOptions {
  bin: string
  /** The argv of one program (after the binary): `app-server` plus Dool2's `-c` overrides and the tool server. */
  args(binding: McpBinding | undefined): string[]
  cwd: string
  spawn: SpawnCliStream
  /** The tool server, opened afresh for every program start. Absent: the program runs without Dool2 tools. */
  mcp?: SessionMcp
  thread(): CodexThreadSettings
  /**
   * Per-thread config computed from the program's own effective config (`config/read`), e.g. to turn off MCP servers
   * that are not Dool2's. Throwing refuses the start (fail closed).
   */
  threadConfig?: (rpc: Pick<JsonRpcClient, 'request'>) => Promise<Record<string, unknown>>
  /** Checks a started thread (e.g. that no MCP server but Dool2's runs). Throwing ends the program (fail closed). */
  checkThread?: (rpc: Pick<JsonRpcClient, 'request'>, threadId: string, started: Json) => Promise<void>
  onPolicyViolation: (v: CodexPolicyViolation) => void
  now?: () => number
  idleMs?: number
  interruptGraceMs?: number
}

/** What a turn needs from its caller. */
export interface CodexTurn {
  text: string
  /** Pictures attached to the message (ADR 0084). */
  images?: readonly MessageImage[]
  /** This turn's tool handler (its sandbox + gate); the program's tool server routes calls to it while it runs. */
  tools?: ToolHandler
  signal?: AbortSignal
  /** The model for this request (a side job on the small model). Absent: the thread's own model. */
  model?: string
  effort?: 'low' | 'medium' | 'high'
}

/** One turn's input items: the pictures the person attached (ADR 0084) as data URLs, then the text. */
const userInput = (text: string, images: readonly MessageImage[] = []) => [
  ...images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` })),
  { type: 'text', text, text_elements: [] },
]

/** The answer to a request the program sends us. Built-in hands are off, so their approvals are declined. */
function answerServerRequest(method: string, params: Json): unknown {
  if (method === 'mcpServer/elicitation/request' && params.serverName === 'dool2')
    return { action: 'accept', content: null }
  if (
    method.endsWith('requestApproval') ||
    method === 'applyPatchApproval' ||
    method === 'execCommandApproval'
  )
    return { decision: 'decline' }
  // A token refresh, a dynamic tool, asking the person through Codex, or anything new: not Dool2's to answer.
  throw new Error(`Not supported by Dool2: ${method}`)
}

/** One started program: the child, its JSON-RPC client, its thread. */
class Program {
  readonly startedAt: number
  readyAt: number | undefined
  readyReported = false
  threadId: string | undefined
  /** The thread's own model and effort (thread/start answer), sent back when a turn has none of its own. */
  model: string | undefined
  effort: string | undefined
  /** Notifications of the turn running now; those between turns are dropped. */
  sink: ((method: string, params: Json) => void) | undefined
  dead = false
  readonly rpc: JsonRpcClient
  ready!: Promise<string>

  constructor(
    readonly proc: CliStreamProcess,
    now: () => number,
  ) {
    this.startedAt = now()
    this.rpc = new JsonRpcClient(proc, (m, p) => this.sink?.(m, p), answerServerRequest)
    void this.rpc.pump().finally(() => {
      this.dead = true
      this.sink?.('dool2/closed', {})
    })
  }

  get alive(): boolean {
    return !this.dead && this.proc.alive
  }
}

/** A small async queue the program's notifications go into and the running turn takes from. */
class NoteQueue {
  #items: [string, Json][] = []
  #wake: (() => void) | undefined

  push(method: string, params: Json): void {
    this.#items.push([method, params])
    this.#wake?.()
  }

  async next(): Promise<[string, Json]> {
    while (this.#items.length === 0) {
      await new Promise<void>((r) => {
        this.#wake = r
      })
      this.#wake = undefined
    }
    return this.#items.shift() as [string, Json]
  }
}

export class CodexSession {
  #program: Program | undefined
  #threadId: string | undefined
  #forkFrom: string | undefined
  #busy = false
  #closed = false
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  #turnId: string | undefined
  /** Steers sent in the running turn, with whether the program took them. */
  #steers: Promise<{ text: string; ok: boolean }>[] = []
  #draining: Promise<void> | undefined
  /** A turn set a model or effort of its own; the next turn sets them back (turn/start overrides are sticky). */
  #override = false
  readonly #now: () => number

  constructor(private readonly o: CodexSessionOptions) {
    this.#now = o.now ?? (() => performance.now())
  }

  /** The Codex thread this conversation runs on; a restart resumes it. */
  get threadId(): string | undefined {
    return this.#threadId
  }

  set threadId(id: string | undefined) {
    this.#threadId = id
    this.#forkFrom = undefined
  }

  /** The next start copies this thread (`thread/fork`) instead of continuing it: a sub-agent's own copy (ADR 0076). */
  forkFrom(threadId: string): void {
    this.#threadId = undefined
    this.#forkFrom = threadId
  }

  get busy(): boolean {
    return this.#busy
  }

  get alive(): boolean {
    return this.#program?.alive ?? false
  }

  /** Start the program and its thread now, if they are not running, so they are up when the message comes. */
  async start(): Promise<string> {
    if (this.#closed) throw new Error('This session is closed')
    const current = this.#program
    if (current?.alive) return current.ready
    this.#program = undefined
    const binding = this.o.mcp ? await this.o.mcp.open() : undefined
    const proc = this.o.spawn(this.o.bin, this.o.args(binding), { cwd: this.o.cwd })
    const program = new Program(proc, this.#now)
    this.#program = program
    void proc.exit.then(() => {
      program.dead = true
      program.sink?.('dool2/closed', {})
      if (this.#program === program) {
        this.#program = undefined
        void this.o.mcp?.close()
      }
    })
    program.ready = this.#handshake(program)
    program.ready.catch(() => proc.kill())
    this.#armIdle()
    return program.ready
  }

  async #handshake(program: Program): Promise<string> {
    const rpc = program.rpc
    await rpc.request('initialize', {
      clientInfo: { name: 'dool2', title: 'Dool2', version: '0.0.0' },
      capabilities: null,
    })
    rpc.notify('initialized')
    const settings = this.o.thread()
    const config = {
      ...(settings.config ?? {}),
      ...(this.o.threadConfig ? await this.o.threadConfig(rpc) : {}),
    }
    const model = settings.model ? await knownModel(rpc, settings.model) : undefined
    const params = {
      cwd: this.o.cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      developerInstructions: settings.developerInstructions,
      ...(model ? { model } : {}),
      ...(Object.keys(config).length > 0 ? { config } : {}),
    }
    const fork = this.#forkFrom
    const method = fork ? 'thread/fork' : this.#threadId ? 'thread/resume' : 'thread/start'
    const from = fork ?? this.#threadId
    const started = await rpc.request<Json>(method, from ? { threadId: from, ...params } : params)
    const thread = isObj(started) && isObj(started.thread) ? started.thread : {}
    if (typeof thread.id !== 'string') throw new Error('Codex did not start a thread')
    if (this.o.checkThread) await this.o.checkThread(rpc, thread.id, started)
    program.threadId = thread.id
    program.model = typeof started.model === 'string' ? started.model : undefined
    program.effort = typeof started.reasoningEffort === 'string' ? started.reasoningEffort : undefined
    program.readyAt = this.#now()
    this.#threadId = thread.id
    this.#forkFrom = undefined
    return thread.id
  }

  /**
   * Hand a message to the running turn (`turn/steer`), so the model reads it at its next step. False when no turn runs
   * (the caller then keeps the message for its own path). A steer the program refuses because the turn just ended
   * starts one more turn, which this turn then reads to its end.
   */
  steer(text: string): boolean {
    const program = this.#program
    const turnId = this.#turnId
    if (!this.#busy || !program?.alive || !turnId || !program.threadId) return false
    this.#steers.push(
      program.rpc
        .request('turn/steer', { threadId: program.threadId, expectedTurnId: turnId, input: userInput(text) })
        .then(
          () => ({ text, ok: true }),
          () => ({ text, ok: false }),
        ),
    )
    return true
  }

  /** Run one turn on the program, starting it first when needed. Yields the turn's events, ending with one turn_end. */
  async *send(turn: CodexTurn): AsyncGenerator<TurnEvent> {
    if (this.#closed) throw new Error('This session is closed')
    if (this.#busy) throw new Error('This session is still running a turn')
    this.#busy = true
    clearTimeout(this.#idleTimer)
    const grace = this.o.interruptGraceMs ?? CODEX_INTERRUPT_GRACE_MS
    let interrupted = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let program: Program | undefined
    let clean = false
    const interrupt = (): void => {
      const p = program
      if (!p?.alive || !p.threadId || !this.#turnId) return
      void p.rpc.request('turn/interrupt', { threadId: p.threadId, turnId: this.#turnId }).catch(() => {})
      clearTimeout(killTimer)
      killTimer = setTimeout(() => p.proc.kill(), grace)
      killTimer.unref?.()
    }
    const onAbort = (): void => {
      if (interrupted) return
      interrupted = true
      interrupt()
    }
    try {
      if (this.#draining) await this.#draining
      if (turn.signal?.aborted) {
        clean = true
        yield { kind: 'turn_end', stop: 'aborted' }
        return
      }
      turn.signal?.addEventListener('abort', onAbort, { once: true })
      const warm = this.#program?.alive === true && this.#program.readyAt !== undefined
      let threadId: string
      try {
        threadId = await this.start()
        program = this.#program
      } catch {
        clean = true
        yield { kind: 'turn_end', stop: interrupted ? 'aborted' : 'error' }
        return
      }
      if (!program) {
        clean = true
        yield { kind: 'turn_end', stop: 'error' }
        return
      }
      if (!program.readyReported && program.readyAt !== undefined) {
        program.readyReported = true
        yield {
          kind: 'metric',
          metric: { name: 'ready', ms: Math.round(program.readyAt - program.startedAt), mode: 'resident' },
        }
      }
      const r = yield* this.#turn(program, threadId, turn, warm, () => interrupted, interrupt)
      clean = r === 'done'
    } finally {
      turn.signal?.removeEventListener('abort', onAbort)
      clearTimeout(killTimer)
      this.o.mcp?.use(undefined)
      const p = program
      if (p) p.sink = undefined
      const turnId = this.#turnId
      if (!clean && p?.alive && turnId) {
        // The reader left before the turn's end: stop the turn and read its last notifications away, so they never
        // reach the next turn; end the program if the turn does not end in time.
        this.#draining = this.#drain(p, turnId, grace).finally(() => {
          this.#draining = undefined
        })
      }
      this.#turnId = undefined
      this.#steers = []
      this.#busy = false
      this.#armIdle()
    }
  }

  /** One turn. 'done': it ended at its turn/completed; 'left': the program ended or the turn could not start. */
  async *#turn(
    program: Program,
    threadId: string,
    turn: CodexTurn,
    warm: boolean,
    interrupted: () => boolean,
    interrupt: () => void,
  ): AsyncGenerator<TurnEvent, 'done' | 'left'> {
    const queue = new NoteQueue()
    program.sink = (m, p) => queue.push(m, p)
    this.o.mcp?.use(turn.tools)
    const mapper = new CodexAppMapper(threadId, this.o.onPolicyViolation)
    let sentAt = this.#now()
    let sawOutput = false
    let text = turn.text

    while (true) {
      // turn/start overrides are sticky: a turn without its own model or effort sets the thread's back.
      const model = turn.model ?? (this.#override ? program.model : undefined)
      const effort = turn.effort ?? (this.#override ? (program.effort ?? 'medium') : undefined)
      this.#override = Boolean(turn.model || turn.effort)
      sentAt = this.#now()
      this.#turnId = undefined
      try {
        const res = await program.rpc.request<Json>('turn/start', {
          threadId,
          input: userInput(text, turn.images),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        })
        const t = isObj(res) && isObj(res.turn) ? res.turn : {}
        this.#turnId = typeof t.id === 'string' ? t.id : undefined
      } catch {
        yield { kind: 'turn_end', stop: interrupted() ? 'aborted' : 'error' }
        return 'left'
      }
      if (interrupted()) interrupt()

      let ended: TurnEvent | undefined
      while (!ended) {
        const [method, params] = await queue.next()
        if (method === 'dool2/closed') {
          yield { kind: 'turn_end', stop: interrupted() ? 'aborted' : 'error' }
          return 'left'
        }
        // Notifications of an earlier turn of this thread (a late line) are not this turn's. Another thread's go to
        // the mapper, which ends the turn (a sub-agent).
        const of = turnOf(params)
        const ours = params.threadId === undefined || params.threadId === threadId
        if (ours && of && this.#turnId && of !== this.#turnId) continue
        if (!sawOutput && CodexAppMapper.isFirstOutput(method, params)) {
          sawOutput = true
          yield metric('first_token', Math.round(this.#now() - sentAt), warm)
        }
        const step = mapper.map(method, params)
        if (step.violation) {
          // A hand Dool2 does not own must never run: end the program; the next message starts it again.
          program.proc.kill()
          for (const ev of step.events) yield ev
          return 'left'
        }
        for (const ev of step.events) {
          if (ev.kind === 'turn_end') ended = ev
          else yield ev
        }
      }
      if (ended.kind === 'turn_end' && ended.stop === 'done' && !interrupted()) {
        // A steer the program refused (the turn had just ended) runs as one more turn, read to its end here.
        const late = (await Promise.all(this.#steers)).filter((s) => !s.ok).map((s) => s.text)
        this.#steers = []
        if (late.length > 0) {
          text = late.join('\n\n')
          continue
        }
      }
      yield ended.kind === 'turn_end' && interrupted() ? { kind: 'turn_end', stop: 'aborted' } : ended
      return 'done'
    }
  }

  /** Stop a turn its reader left and read its notifications to its end; end the program if that takes too long. */
  async #drain(program: Program, turnId: string, grace: number): Promise<void> {
    const queue = new NoteQueue()
    program.sink = (m, p) => queue.push(m, p)
    if (program.threadId) {
      void program.rpc.request('turn/interrupt', { threadId: program.threadId, turnId }).catch(() => {})
    }
    const timer = setTimeout(() => program.proc.kill(), grace)
    timer.unref?.()
    try {
      while (true) {
        const [method, params] = await queue.next()
        if (method === 'dool2/closed') return
        if (method === 'turn/completed' && isObj(params.turn) && params.turn.id === turnId) return
      }
    } finally {
      clearTimeout(timer)
      program.sink = undefined
    }
  }

  #armIdle(): void {
    clearTimeout(this.#idleTimer)
    if (this.#closed || this.#busy || !this.#program?.alive) return
    this.#idleTimer = setTimeout(() => void this.stop(), this.o.idleMs ?? CODEX_IDLE_MS)
    this.#idleTimer.unref?.()
  }

  /** End the program (idle, or a new segment). The session stays usable: the next message starts it again. */
  async stop(): Promise<void> {
    clearTimeout(this.#idleTimer)
    const program = this.#program
    this.#program = undefined
    this.#override = false
    if (program?.alive) {
      // Closing stdin lets Codex finish writing the thread and exit on its own.
      program.sink = undefined
      program.proc.end()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([program.proc.exit, new Promise<void>((r) => (timer = setTimeout(r, 3000)))])
      clearTimeout(timer)
      program.proc.kill()
    }
    await this.o.mcp?.close()
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.stop()
  }
}

/** The turn a notification belongs to, when it says. */
function turnOf(params: Json): string | undefined {
  if (typeof params.turnId === 'string') return params.turnId
  return isObj(params.turn) && typeof params.turn.id === 'string' ? params.turn.id : undefined
}

function metric(name: BrainMetric['name'], ms: number, warm: boolean): TurnEvent {
  return { kind: 'metric', metric: { name, ms, mode: 'resident', warm } }
}

/**
 * The model if this Codex knows it (`model/list`), else undefined so the thread runs on Codex's own default. The
 * profile table names models of the version Dool2 checked; a newer catalog without them must not fail every turn.
 */
export async function knownModel(
  rpc: Pick<JsonRpcClient, 'request'>,
  model: string,
): Promise<string | undefined> {
  try {
    const r = await rpc.request<{ data?: { id?: unknown; model?: unknown }[] }>('model/list', {
      includeHidden: true,
    })
    return r.data?.some((m) => m.id === model || m.model === model) ? model : undefined
  } catch {
    return undefined
  }
}
