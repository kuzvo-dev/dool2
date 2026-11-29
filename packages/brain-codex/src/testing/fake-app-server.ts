// A `codex app-server` that replays a recording (fixtures/app-server-*.jsonl: `{dir, ms, ...message}` lines) so the
// session tests never start a real CLI. When the client sends the k-th request or notification of a method, the fake
// prints what the program printed after the k-th one of that method in the recording, up to the next client line,
// with response ids rewritten to the client's. A request the recording does not have gets an empty result (or what
// `extra` answers).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { CliExit, CliStreamProcess, SpawnCliStream } from '@dool2/brain-cli-util'

type Json = Record<string, unknown>

export function recording(name: string): Json[] {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Json)
    .filter((m) => m['//'] === undefined)
}

export type Extra = (method: string, params: Json, proc: FakeAppServer) => Json[] | undefined

export class FakeAppServer implements CliStreamProcess {
  written: Json[] = []
  ended = false
  killed = false
  #queue: string[] = []
  #wake: (() => void) | undefined
  #done = false
  #seen = new Map<string, number>()
  #ids = new Map<unknown, unknown>()
  #resolveExit!: (v: CliExit) => void
  exit = new Promise<CliExit>((r) => {
    this.#resolveExit = r
  })
  lines: AsyncIterator<string>

  constructor(
    readonly args: string[],
    private readonly rec: Json[],
    private readonly extra?: Extra,
  ) {
    const self = this
    this.lines = (async function* () {
      while (true) {
        while (self.#queue.length) yield self.#queue.shift() as string
        if (self.#done) return
        await new Promise<void>((r) => {
          self.#wake = r
        })
      }
    })()
  }

  get alive(): boolean {
    return !this.#done
  }

  /** Print messages on stdout. */
  push(msgs: Json[]): void {
    for (const m of msgs) this.#queue.push(JSON.stringify(m))
    this.#wake?.()
  }

  die(code: number | null = 1): void {
    if (this.#done) return
    this.#done = true
    this.#wake?.()
    this.#resolveExit({ code, stderrTail: '' })
  }

  write(line: string): boolean {
    if (this.#done || this.ended) return false
    const msg = JSON.parse(line) as Json
    this.written.push(msg)
    if (typeof msg.method !== 'string') return true
    const method = msg.method
    const params = (msg.params ?? {}) as Json
    const extra = this.extra?.(method, params, this)
    if (extra) {
      queueMicrotask(() =>
        this.push(extra.map((m) => ('id' in m && m.id === '$id' ? { ...m, id: msg.id } : m))),
      )
      return true
    }
    const k = this.#seen.get(method) ?? 0
    this.#seen.set(method, k + 1)
    let found = -1
    let count = 0
    for (let i = 0; i < this.rec.length; i++) {
      const r = this.rec[i] as Json
      if (r.dir === 'out' && r.method === method && count++ === k) {
        found = i
        break
      }
    }
    if (found < 0) {
      if (msg.id !== undefined) queueMicrotask(() => this.push([{ id: msg.id, result: {} }]))
      return true
    }
    const recorded = this.rec[found] as Json
    if (msg.id !== undefined) this.#ids.set(recorded.id, msg.id)
    const out: Json[] = []
    for (let i = found + 1; i < this.rec.length; i++) {
      const r = this.rec[i] as Json
      if (r.dir === 'out') break
      const { dir: _d, ms: _m, ...m } = r
      if (m.method === undefined && this.#ids.has(m.id)) m.id = this.#ids.get(m.id)
      out.push(m)
    }
    queueMicrotask(() => this.push(out))
    return true
  }

  end(): void {
    this.ended = true
    queueMicrotask(() => this.die(0))
  }

  kill(): void {
    this.killed = true
    this.die(null)
  }

  /** The client requests written, in order (method names). */
  get methods(): string[] {
    return this.written.filter((w) => typeof w.method === 'string').map((w) => w.method as string)
  }

  request(method: string, n = 0): Json | undefined {
    return this.written.filter((w) => w.method === method)[n]?.params as Json | undefined
  }
}

/** A spawner that starts a FakeAppServer per call, replaying `rec(index)`. */
export function fakeAppServer(
  rec: (index: number) => Json[],
  extra?: Extra,
): { spawn: SpawnCliStream; procs: FakeAppServer[] } {
  const procs: FakeAppServer[] = []
  const spawn: SpawnCliStream = (_command, args) => {
    const p = new FakeAppServer(args, rec(procs.length), extra)
    procs.push(p)
    return p
  }
  return { spawn, procs }
}
