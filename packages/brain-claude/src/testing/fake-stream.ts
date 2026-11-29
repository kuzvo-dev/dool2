// A scripted resident `claude` program for the session tests: it answers each stdin line with captured stdout lines
// (fixtures/stream-*.jsonl, recorded on the installed CLI), so no real CLI runs in CI.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { CliExit, CliStreamProcess, SpawnCliStream } from '@dool2/brain-cli-util'

type Json = Record<string, unknown>

export const fixture = (name: string): string[] =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), 'utf8')
    .split('\n')
    .filter(Boolean)

const typeOf = (l: string) => (JSON.parse(l) as { type?: string }).type

/** Captured lines split into turns: each ends at its result line (lines after the last result go with it). */
export function turns(lines: string[]): string[][] {
  const out: string[][] = [[]]
  for (const l of lines) {
    ;(out.at(-1) as string[]).push(l)
    if (typeOf(l) === 'result') out.push([])
  }
  const tail = out.pop() as string[]
  ;(out.at(-1) as string[]).push(...tail)
  return out
}

/** A capture with stdin markers (`{"//":"stdin",...}`) split into what the program printed after each stdin line. */
export function afterEachInput(lines: string[]): string[][] {
  const out: string[][] = [[]]
  for (const l of lines) {
    const o = JSON.parse(l) as Json
    if (o['//'] === 'stdin') out.push([])
    else (out.at(-1) as string[]).push(l)
  }
  return out.slice(1)
}

export type Reply = (msg: Json, proc: FakeProc) => string[] | undefined

export class FakeProc implements CliStreamProcess {
  written: Json[] = []
  ended = false
  killed = false
  #queue: string[] = []
  #wake: (() => void) | undefined
  #done = false
  #resolveExit!: (v: CliExit) => void
  exit = new Promise<CliExit>((r) => {
    this.#resolveExit = r
  })
  lines: AsyncIterator<string>

  constructor(
    readonly args: string[],
    private readonly reply: Reply,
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

  /** Print lines on stdout. Echoed user lines (isReplay) get the uuid of the written line with the same text. */
  push(lines: string[]): void {
    for (const l of lines) {
      const o = JSON.parse(l) as Json
      if (o.type === 'user' && o.isReplay === true) {
        const text = (o.message as { content?: unknown } | undefined)?.content
        const mine = this.written.find(
          (w) => w.type === 'user' && (w.message as { content?: unknown }).content === text,
        )
        if (mine) o.uuid = mine.uuid
        this.#queue.push(JSON.stringify(o))
      } else this.#queue.push(l)
    }
    this.#wake?.()
  }

  /** The program ends on its own (a crash, or after stdin closed). */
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
    const req = msg.request as { subtype?: string } | undefined
    if (msg.type === 'control_request' && req?.subtype === 'initialize') {
      this.push([
        JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: msg.request_id, response: {} },
        }),
      ])
      return true
    }
    const out = this.reply(msg, this)
    if (out) this.push(out)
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

  /** The text of each user line written, in order. */
  get userTexts(): string[] {
    return this.written
      .filter((w) => w.type === 'user')
      .map((w) => (w.message as { content: string }).content)
  }

  get controls(): string[] {
    return this.written
      .filter((w) => w.type === 'control_request')
      .map((w) => (w.request as { subtype: string }).subtype)
  }
}

/** A spawner that starts a FakeProc per call, each answering with `reply` (the program index is passed through). */
export function fakeSpawn(reply: (index: number) => Reply): { spawn: SpawnCliStream; procs: FakeProc[] } {
  const procs: FakeProc[] = []
  const spawn: SpawnCliStream = (_command, args) => {
    const p = new FakeProc(args, reply(procs.length))
    procs.push(p)
    return p
  }
  return { spawn, procs }
}

/** Reply to each user line with the next of `scripted` (one array of lines per user line). */
export function inOrder(scripted: string[][]): Reply {
  const queue = [...scripted]
  return (msg) => (msg.type === 'user' ? (queue.shift() ?? []) : undefined)
}

/** Captured lines as a program with the Dool2 tool server would print them (its init lists a Dool2 tool). */
export function withDool2Tools(lines: string[]): string[] {
  return lines.map((l) => {
    const o = JSON.parse(l) as Json
    return o.type === 'system' && o.subtype === 'init'
      ? JSON.stringify({ ...o, tools: ['mcp__dool2__code'] })
      : l
  })
}
