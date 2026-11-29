// `codex app-server` speaks JSON-RPC 2.0 over stdio, one message per line (without the `jsonrpc` field). Dool2 sends
// requests (`initialize`, `thread/start`, `turn/start`, `turn/steer`, `turn/interrupt`) and notifications
// (`initialized`); the server sends responses, notifications (the turn's events) and a few requests of its own
// (approvals), which Dool2 answers through `onServerRequest`. Kept from v1's adapter, rebuilt on CliStreamProcess.

import type { CliStreamProcess } from '@dool2/brain-cli-util'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

export type NotificationHandler = (method: string, params: Json) => void
/** Answers a request the server sends (approvals and so on). Throwing answers with a JSON-RPC error. */
export type ServerRequestHandler = (method: string, params: Json) => unknown

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message)
  }
}

export class JsonRpcClient {
  #nextId = 1
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  #closed = false

  constructor(
    private readonly proc: CliStreamProcess,
    private readonly onNotification: NotificationHandler,
    private readonly onServerRequest: ServerRequestHandler,
  ) {}

  get closed(): boolean {
    return this.#closed
  }

  /** Read the program's stdout until it ends. Pending requests then fail. */
  async pump(): Promise<void> {
    try {
      while (true) {
        const next = await this.proc.lines.next()
        if (next.done) break
        let msg: unknown
        try {
          msg = JSON.parse(next.value)
        } catch {
          continue
        }
        if (isObj(msg)) this.#dispatch(msg)
      }
    } catch {}
    this.#closed = true
    for (const p of this.#pending.values()) p.reject(new RpcError('Codex connection closed'))
    this.#pending.clear()
  }

  #dispatch(msg: Json): void {
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
    if (typeof msg.method === 'string') {
      const params = isObj(msg.params) ? msg.params : {}
      if (!hasId) {
        try {
          this.onNotification(msg.method, params)
        } catch {}
        return
      }
      try {
        const result = this.onServerRequest(msg.method, params)
        this.#write({ id: msg.id, result: result ?? {} })
      } catch (err) {
        this.#write({ id: msg.id, error: { code: -32000, message: (err as Error).message } })
      }
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.#pending.get(msg.id)
    if (!p) return
    this.#pending.delete(msg.id)
    if (isObj(msg.error)) {
      const e = msg.error as { message?: unknown; code?: unknown }
      p.reject(
        new RpcError(
          typeof e.message === 'string' ? e.message : 'Codex request failed',
          typeof e.code === 'number' ? e.code : undefined,
        ),
      )
    } else p.resolve(msg.result)
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.#closed) return Promise.reject(new RpcError('Codex connection closed'))
    const id = this.#nextId++
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      if (!this.#write({ id, method, params })) {
        this.#pending.delete(id)
        reject(new RpcError('Codex connection closed'))
      }
    })
  }

  notify(method: string, params?: unknown): void {
    this.#write(params === undefined ? { method } : { method, params })
  }

  #write(msg: Json): boolean {
    return this.proc.write(JSON.stringify(msg))
  }
}
