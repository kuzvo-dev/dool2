// A resident Claude Code program (ADR 0054, after v1's ADR 0035): one `claude -p --input-format stream-json` kept for
// a conversation segment instead of one per round. Each message goes in on stdin as one stream-json user line, and the
// turn ends at its `result` line; the program, its sign-in check and the Dool2 tool server start once.
//
// Checked on the installed CLI (2.1.325, fixtures/stream-*.jsonl):
//   - Several turns on one program keep the conversation; `--resume <id>` continues it in a new program.
//   - An `initialize` control request is answered once the program is up (about 320 ms on a Mac), before any message:
//     that answer is the "ready" time. Nothing in it is read but its arrival (it also describes the account; Dool2
//     never looks at sign-in data).
//   - A user line written while a turn runs is read by the model at its next step (after the running tool call) and
//     the turn still ends with one `result`. `--replay-user-messages` echoes each line back when the CLI takes it, so a
//     line it has not taken by the `result` is known to start one more turn, which this turn then reads to its end.
//   - An `interrupt` control request ends the running turn within about 0.1 s (`result` error_during_execution), and
//     the same program takes the next message.
//
// The official CLI runs unmodified with the same flags as a per-round turn (`--tools ""`, `--strict-mcp-config`, only
// the Dool2 tools allowed). Dool2 never handles its sign-in or tokens.

import { randomUUID } from 'node:crypto'
import type { CliStreamProcess, SpawnCliStream } from '@dool2/brain-cli-util'
import { DOOL2_MCP_SERVER_NAME, type McpBinding, type SessionMcp } from '@dool2/brain-cli-util'
import type { BrainMetric, MessageImage, ToolHandler, TurnEvent } from '@dool2/core'
import { makeClaudeParser } from './parse.js'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/** The Dool2 tools as the CLI names them. Any other tool in a program's list ends the turn (ADR 0003). */
export const DOOL2_TOOL_PREFIX = `mcp__${DOOL2_MCP_SERVER_NAME}__`

/** How long a program may sit without a message before it is ended. The next message starts it again (`--resume`). */
export const RESIDENT_IDLE_MS = 30 * 60_000
/** After a stop, how long the turn may take to end before the program is ended. */
export const INTERRUPT_GRACE_MS = 5_000

/**
 * A message as one stdin line. The uuid lets the CLI's echo (`--replay-user-messages`) say when it took the line.
 * Pictures the person attached (ADR 0084) go in as image blocks before the text, the shape the CLI's stream-json
 * input takes.
 */
export function userLine(text: string, uuid: string, images: readonly MessageImage[] = []): string {
  const content = images.length
    ? [
        ...images.map((i) => ({
          type: 'image',
          source: { type: 'base64', media_type: i.mediaType, data: i.data },
        })),
        { type: 'text', text },
      ]
    : text
  return JSON.stringify({
    type: 'user',
    uuid,
    session_id: '',
    parent_tool_use_id: null,
    message: { role: 'user', content },
  })
}

/** A control request as one stdin line (`initialize` to learn when the program is ready, `interrupt` to stop). */
export function controlLine(id: string, subtype: 'initialize' | 'interrupt'): string {
  return JSON.stringify({ type: 'control_request', request_id: id, request: { subtype } })
}

/** The answer to a control request the CLI sends us: none are expected with these flags, so each is declined. */
function declineLine(id: string): string {
  return JSON.stringify({
    type: 'control_response',
    response: { subtype: 'error', request_id: id, error: 'Not supported by Dool2' },
  })
}

export interface ClaudeSessionOptions {
  bin: string
  /** The argv of one program: the tool server binding for this start and the session to continue, when known. */
  args(binding: McpBinding | undefined, resumeId: string | undefined): string[]
  cwd: string
  spawn: SpawnCliStream
  /** The tool server, opened afresh for every program start. Absent: the program runs without Dool2 tools. */
  mcp?: SessionMcp
  /** Clock for the metrics; injected in tests. */
  now?: () => number
  idleMs?: number
  interruptGraceMs?: number
}

/** A small async queue: the program's reader pushes lines, the running turn takes them. */
class LineQueue {
  #items: Json[] = []
  #wake: (() => void) | undefined
  #closed = false

  push(line: Json): void {
    this.#items.push(line)
    this.#wake?.()
  }

  close(): void {
    this.#closed = true
    this.#wake?.()
  }

  async next(): Promise<Json | undefined> {
    while (this.#items.length === 0) {
      if (this.#closed) return undefined
      await new Promise<void>((r) => {
        this.#wake = r
      })
      this.#wake = undefined
    }
    return this.#items.shift()
  }
}

/** One started program: the child, its reader, and what was learned about it. */
class Program {
  readonly startedAt: number
  readyAt: number | undefined
  readyReported = false
  /** The `system init` line of this program was seen (its tool list is checked once). */
  sawInit = false
  /** The lines of the turn running now; lines between turns are dropped. */
  sink: LineQueue | undefined
  dead = false

  constructor(
    readonly proc: CliStreamProcess,
    now: () => number,
    onSessionId: (id: string) => void,
  ) {
    this.startedAt = now()
    proc.write(controlLine('dool2-ready', 'initialize'))
    void (async () => {
      try {
        while (true) {
          const next = await proc.lines.next()
          if (next.done) break
          let obj: unknown
          try {
            obj = JSON.parse(next.value)
          } catch {
            continue
          }
          if (!isObj(obj)) continue
          if (typeof obj.session_id === 'string' && obj.session_id) onSessionId(obj.session_id)
          if (obj.type === 'control_response') {
            const r = isObj(obj.response) ? obj.response : {}
            if (r.request_id === 'dool2-ready' && this.readyAt === undefined) this.readyAt = now()
            continue
          }
          if (obj.type === 'control_request') {
            if (typeof obj.request_id === 'string') proc.write(declineLine(obj.request_id))
            continue
          }
          this.sink?.push(obj)
        }
      } catch {}
      this.dead = true
      this.sink?.close()
    })()
  }

  get alive(): boolean {
    return !this.dead && this.proc.alive
  }
}

/** What a turn needs from its caller. */
export interface SessionTurn {
  text: string
  /** Pictures attached to the message (ADR 0084). */
  images?: readonly MessageImage[]
  /** This turn's tool handler (its sandbox + gate); the program's tool server routes calls to it while it runs. */
  tools?: ToolHandler
  /** Stops the turn (an interrupt, then the program is ended if the turn does not end in time). */
  signal?: AbortSignal
}

export class ClaudeSession {
  #program: Program | undefined
  #sessionId: string | undefined
  #busy = false
  #closed = false
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  /** Lines written in the running turn that the CLI has not taken yet (no echo seen). */
  #pending = new Set<string>()
  /** The CLI echoes the lines it takes (`--replay-user-messages`); seen once, an unechoed line means another turn. */
  #echoes = false
  /** A turn left before its end: its last lines are read to the end before the next message goes in. */
  #draining: Promise<void> | undefined
  readonly #now: () => number

  constructor(private readonly o: ClaudeSessionOptions) {
    this.#now = o.now ?? (() => performance.now())
  }

  /** The CLI session id this conversation runs under (learned from the stream); a restart continues it. */
  get sessionId(): string | undefined {
    return this.#sessionId
  }

  set sessionId(id: string | undefined) {
    this.#sessionId = id
  }

  get busy(): boolean {
    return this.#busy
  }

  get alive(): boolean {
    return this.#program?.alive ?? false
  }

  /** Start the program now, if it is not running, so it and its tool server are up when the message comes. */
  async start(): Promise<void> {
    if (this.#closed || this.#program?.alive) return
    this.#program = undefined
    const binding = this.o.mcp ? await this.o.mcp.open() : undefined
    const proc = this.o.spawn(this.o.bin, this.o.args(binding, this.#sessionId), { cwd: this.o.cwd })
    const program = new Program(proc, this.#now, (id) => {
      this.#sessionId = id
    })
    this.#program = program
    void proc.exit.then(() => {
      program.dead = true
      program.sink?.close()
      // The tool server of a program that ended is closed with it (a restart opens a new one with a new token).
      if (this.#program === program) {
        this.#program = undefined
        void this.o.mcp?.close()
      }
    })
    this.#armIdle()
  }

  /**
   * Hand a message to the running turn as a user line, so the model reads it at its next step. False when no turn runs
   * (the caller then keeps the message for its own path).
   */
  steer(text: string): boolean {
    const program = this.#program
    if (!this.#busy || !program?.alive || !program.sink) return false
    const uuid = randomUUID()
    if (!program.proc.write(userLine(text, uuid))) return false
    this.#pending.add(uuid)
    return true
  }

  /** Run one turn on the program, starting it first when needed. Yields the turn's events, ending with one turn_end. */
  async *send(turn: SessionTurn): AsyncGenerator<TurnEvent> {
    if (this.#closed) throw new Error('This session is closed')
    if (this.#busy) throw new Error('This session is still running a turn')
    this.#busy = true
    clearTimeout(this.#idleTimer)
    const grace = this.o.interruptGraceMs ?? INTERRUPT_GRACE_MS
    let interrupted = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let program: Program | undefined
    let clean = false
    const onAbort = (): void => {
      if (interrupted || !program?.alive) return
      interrupted = true
      program.proc.write(controlLine(`dool2-stop-${randomUUID()}`, 'interrupt'))
      const p = program
      killTimer = setTimeout(() => p.proc.kill(), grace)
      killTimer.unref?.()
    }
    try {
      if (this.#draining) await this.#draining
      if (turn.signal?.aborted) {
        clean = true
        yield { kind: 'turn_end', stop: 'aborted' }
        return
      }
      turn.signal?.addEventListener('abort', onAbort, { once: true })

      for (let attempt = 0; ; attempt++) {
        await this.start()
        program = this.#program
        if (!program) {
          clean = true
          yield { kind: 'turn_end', stop: 'error' }
          return
        }
        const r = yield* this.#turn(program, turn, attempt === 0, () => interrupted)
        if (r === 'retry') {
          program.proc.kill()
          await program.proc.exit
          continue
        }
        clean = r === 'done'
        return
      }
    } finally {
      turn.signal?.removeEventListener('abort', onAbort)
      clearTimeout(killTimer)
      this.o.mcp?.use(undefined)
      const p = program
      if (p) p.sink = undefined
      if (!clean && p?.alive) {
        // The reader left before the turn's end (the turn was stopped, or the caller broke off). Stop the turn and read
        // its last lines away, so they never reach the next turn; end the program if the turn does not end in time.
        this.#draining = this.#drain(p, interrupted, grace).finally(() => {
          this.#draining = undefined
        })
      }
      this.#pending.clear()
      this.#busy = false
      this.#armIdle()
    }
  }

  /** One turn on `program`. 'done': ended at its result; 'retry': came up without Dool2 tools; 'left': the program ended. */
  async *#turn(
    program: Program,
    turn: SessionTurn,
    canRetry: boolean,
    interrupted: () => boolean,
  ): AsyncGenerator<TurnEvent, 'done' | 'retry' | 'left'> {
    const sink = new LineQueue()
    program.sink = sink
    this.o.mcp?.use(turn.tools)
    const parser = makeClaudeParser({ toolsViaMcp: true })
    const uuid = randomUUID()
    const warm = program.readyAt !== undefined
    const sentAt = this.#now()
    if (!program.proc.write(userLine(turn.text, uuid, turn.images))) {
      if (canRetry) return 'retry'
      yield { kind: 'turn_end', stop: 'error' }
      return 'done'
    }
    const metric = (name: BrainMetric['name'], from: number): TurnEvent => ({
      kind: 'metric',
      metric: {
        name,
        ms: Math.round(this.#now() - from),
        mode: 'resident',
        ...(name === 'ready' ? {} : { warm }),
      },
    })
    let sawRequest = false
    let sawToken = false
    let yielded = false

    while (true) {
      const line = await sink.next()
      if (!program.readyReported && program.readyAt !== undefined) {
        program.readyReported = true
        yield {
          kind: 'metric',
          metric: { name: 'ready', ms: Math.round(program.readyAt - program.startedAt), mode: 'resident' },
        }
      }
      if (!line) {
        // The program ended during the turn.
        yield { kind: 'turn_end', stop: interrupted() ? 'aborted' : 'error' }
        return 'left'
      }

      if (line.type === 'system' && line.subtype === 'init' && !program.sawInit) {
        program.sawInit = true
        const tools = Array.isArray(line.tools) ? line.tools.filter((t) => typeof t === 'string') : []
        if (tools.some((t) => !t.startsWith(DOOL2_TOOL_PREFIX))) {
          // A tool Dool2 does not own (the CLI's own shell, files or web) must never run: end the program.
          program.proc.kill()
          yield { kind: 'turn_end', stop: 'error' }
          return 'left'
        }
        if (this.o.mcp && canRetry && !yielded && !tools.some((t) => t.startsWith(DOOL2_TOOL_PREFIX))) {
          // The tool server was late: start the program once more instead of answering without Dool2's hands.
          return 'retry'
        }
      }
      if (
        line.type === 'system' &&
        line.subtype === 'status' &&
        line.status === 'requesting' &&
        !sawRequest
      ) {
        sawRequest = true
        yield metric('request', sentAt)
      }
      if (line.type === 'user') {
        if (line.isReplay === true && typeof line.uuid === 'string') {
          this.#echoes = true
          this.#pending.delete(line.uuid)
        }
        continue
      }
      if (line.type === 'result') {
        if (interrupted()) {
          yield { kind: 'turn_end', stop: 'aborted' }
          return 'done'
        }
        // A message written during the turn that the CLI has not taken yet runs as one more turn: read on to its end.
        if (this.#echoes && this.#pending.size > 0) continue
        for (const ev of parser.push(line)) yield ev
        return 'done'
      }
      if (
        !sawToken &&
        ((line.type === 'stream_event' &&
          isObj(line.event) &&
          (line.event.type === 'content_block_start' || line.event.type === 'content_block_delta')) ||
          line.type === 'assistant')
      ) {
        sawToken = true
        yield metric('first_token', sentAt)
      }
      for (const ev of parser.push(line)) {
        if (ev.kind === 'turn_end') continue
        yielded = true
        yield ev
      }
    }
  }

  /** Stop a turn its reader left and read its lines to its `result`; end the program if that takes too long. */
  async #drain(program: Program, interrupted: boolean, grace: number): Promise<void> {
    const sink = new LineQueue()
    program.sink = sink
    if (!interrupted) program.proc.write(controlLine(`dool2-stop-${randomUUID()}`, 'interrupt'))
    const timer = setTimeout(() => program.proc.kill(), grace)
    timer.unref?.()
    try {
      while (true) {
        const line = await sink.next()
        if (!line) return
        if (line.type === 'result') return
      }
    } finally {
      clearTimeout(timer)
      if (program.sink === sink) program.sink = undefined
    }
  }

  #armIdle(): void {
    clearTimeout(this.#idleTimer)
    if (this.#closed || this.#busy || !this.#program?.alive) return
    this.#idleTimer = setTimeout(() => void this.stop(), this.o.idleMs ?? RESIDENT_IDLE_MS)
    this.#idleTimer.unref?.()
  }

  /** End the program (idle, or a new segment). The session stays usable: the next message starts it again. */
  async stop(): Promise<void> {
    clearTimeout(this.#idleTimer)
    const program = this.#program
    this.#program = undefined
    if (program?.alive) {
      // Closing stdin lets the CLI finish writing its session and exit on its own.
      program.sink = undefined
      program.proc.end()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([program.proc.exit, new Promise<void>((r) => (timer = setTimeout(r, 3000)))])
      clearTimeout(timer)
      program.proc.kill()
    }
    await this.o.mcp?.close()
  }

  /** End the program and refuse further turns. */
  async close(): Promise<void> {
    this.#closed = true
    await this.stop()
  }
}
