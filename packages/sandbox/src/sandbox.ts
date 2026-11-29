// The code-execution hand (v2 "few tools, big hands"). Model-written JavaScript runs in QuickJS compiled to
// WebAssembly, inside the daemon. Nothing of the host process is reachable from inside — no network, file system,
// process, or timers — except through the read-only host bridges (page/vault/pc/fs). Host objects are read-only
// proxies: writing one, or reaching for `constructor`/`__proto__`/`prototype`, throws. Per call there is a time and
// memory limit; the scope persists across calls within one session; only `console.log`/`console.error` text, a
// completion value, and a few image references come back. A snippet runs as the body of an async function, so it can
// `await` and `return` at the top level; its top-level declarations stay visible to later calls, and with no `return`
// its last expression is the value. (Aside's REPL design, research/aside/REPORT §3, §8.1.)

import type { GatedAction } from '@dool2/core'
import type {
  InterruptHandler,
  QuickJSContext,
  QuickJSHandle,
  QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import {
  BRIDGE_METHODS,
  type BridgeMethodMeta,
  type BridgeName,
  type HostBridges,
  isActingCall,
} from './bridges.js'
import { lastExpressionCandidates, topLevelNames } from './snippet.js'

/** An image produced by the run, returned as an opaque reference rather than inline bytes. */
export interface ImageRef {
  id: string
  alt?: string
}

export interface SandboxLimits {
  /** Wall-clock budget for a single `run` call. */
  timeMs: number
  /** Heap cap for the QuickJS runtime. */
  memoryBytes: number
  /** Characters of `console` output kept. */
  printedMax: number
  /** Image references kept. */
  maxImages: number
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeMs: 10_000,
  memoryBytes: 128 << 20,
  printedMax: 50_000,
  maxImages: 4,
}

export interface SandboxOptions {
  /** The host implementations. The daemon provides the real ones; tests provide fakes. */
  bridges: HostBridges
  limits?: Partial<SandboxLimits>
  /**
   * Called just before an acting bridge method runs (page.click, vault.fillLogin, …) with the {@link GatedAction}
   * that classifies it, so the daemon's autonomy gate (ADR 0047) can weigh it. The gate is NOT implemented here.
   * Throwing/rejecting from this hook stops the action (the bridge call rejects), which is how a blocked or
   * unsigned action surfaces to the model.
   */
  onAction?: (action: GatedAction, run: RunContext) => void | Promise<void>
  /**
   * Receives what code passes to the global `__dool2_note(data)`: plain JSON data for the daemon's metrics (a recipe
   * replay reports its hit or miss this way, ADR 0055). It returns nothing to the code and can do nothing on the host;
   * anything the code passes is only data, capped at 2,000 characters. Unset -> no `__dool2_note` global.
   */
  onNote?: (note: unknown, run: RunContext) => void
}

/**
 * The per-run context handed to {@link SandboxOptions.onAction}: which run the acting call belongs to, and whether
 * that run is past its deadline. A host bridge promise can outlive its run (the snippet timed out while a call was in
 * flight), so the sandbox refuses an acting call whose run is cancelled, both before and after the gate; a gate that
 * awaits (a phone card, a live page lookup) should check {@link RunContext.cancelled} too.
 */
export interface RunContext {
  /** The id the caller passed to `run` (the tool call id), or a generated one. */
  readonly id: string
  /** True once the run hit its deadline or finished. Acting calls of a cancelled run never execute. */
  readonly cancelled: boolean
}

export interface RunOptions {
  /** Id for this run, passed to onAction so a caller can key per-call state (e.g. the tool call id). */
  id?: string
}

export interface SandboxResult {
  ok: boolean
  /** `console.log`/`console.error` lines, capped at `printedMax` characters. */
  printed: string[]
  /**
   * Completion value: what the snippet `return`s, else its last top-level expression, else the `result` global.
   * A single expression is its own value.
   */
  value?: unknown
  /** Image references passed to `display(...)`, capped at `maxImages`. */
  images: ImageRef[]
  error?: string
  ms: number
}

interface Engine {
  qjs: QuickJSWASMModule
  deadline: (at: number) => InterruptHandler
}

/** The engine (~3 MB) loads on the first run, never eagerly: shared across every Sandbox in the process. */
let enginePromise: Promise<Engine> | undefined
const loadEngine = async (): Promise<Engine> => {
  const [core, variant] = await Promise.all([
    import('quickjs-emscripten-core'),
    import('@jitl/quickjs-singlefile-mjs-release-sync'),
  ])
  return {
    qjs: await core.newQuickJSWASMModuleFromVariant(variant.default),
    deadline: core.shouldInterruptAfterDeadline,
  }
}

function getEngine(): Promise<Engine> {
  enginePromise ??= loadEngine()
  return enginePromise
}

type EvalOutcome =
  | { kind: 'ok'; value: unknown }
  | { kind: 'syntax'; error: string }
  | { kind: 'error'; error: string }

/** Globals a snippet's own declaration must not replace for later calls: the host bridges and the run channels. */
const RESERVED = new Set([
  'page',
  'vault',
  'pc',
  'fs',
  'routines',
  'console',
  'display',
  'globalThis',
  '__dool2_note',
  '__dool2_bind',
])

/** The wrapper adds this many lines in front of the snippet; error line numbers are shifted back by it. */
const WRAP_LINES = 1

/**
 * One sandbox session. Keep an instance alive to run several code snippets with a shared scope (top-level
 * `let`/`const`/`var`/`function`/`class` names, bare assignments and `globalThis` properties persist across `run`
 * calls). Call `dispose()` when the session ends.
 */
export class Sandbox {
  readonly #bridges: HostBridges
  readonly #limits: SandboxLimits
  readonly #onAction: ((action: GatedAction, run: RunContext) => void | Promise<void>) | undefined
  readonly #onNote: ((note: unknown, run: RunContext) => void) | undefined

  #context: QuickJSContext | undefined
  /** The run currently executing. Bridge functions read it at call time, so a call is tied to the run that made it. */
  #run: RunState | undefined
  /** Runs are serialized: the QuickJS context, console buffer and `result` channel are shared, not reentrant. */
  #queue: Promise<unknown> = Promise.resolve()
  #runSeq = 0

  // Reset at the start of each run; the injected console/display close over these.
  #printed: string[] = []
  #printedSize = 0
  #images: ImageRef[] = []

  constructor(opts: SandboxOptions) {
    this.#bridges = opts.bridges
    this.#limits = { ...DEFAULT_LIMITS, ...opts.limits }
    this.#onAction = opts.onAction
    this.#onNote = opts.onNote
  }

  /**
   * Run one code snippet. Resolves to printed text, a completion value, and image references. Concurrent calls are
   * queued and run one at a time.
   */
  run(code: string, opts: RunOptions = {}): Promise<SandboxResult> {
    const next = this.#queue.then(() => this.#runOne(code, opts))
    this.#queue = next.catch(() => undefined)
    return next
  }

  async #runOne(code: string, opts: RunOptions): Promise<SandboxResult> {
    const { vm, engine } = await this.#ensure()
    const started = Date.now()
    const run: RunState = { id: opts.id ?? `run-${++this.#runSeq}`, cancelled: false }
    this.#run = run
    this.#printed = []
    this.#printedSize = 0
    this.#images = []
    vm.runtime.setInterruptHandler(engine.deadline(started + this.#limits.timeMs))

    // Clear the reserved `result` output channel so a prior call's value does not leak in.
    const clear = vm.evalCode('delete globalThis.result; globalThis.result = undefined', 'reset.js')
    if (clear.error) clear.error.dispose()
    else clear.value.dispose()

    let value: unknown
    let errorMsg: string | undefined
    try {
      // Expression form first: it captures a bare final expression (including top-level `await`). If the snippet is
      // not a single expression it fails to compile, and we fall back to statement form: the snippet as the body of an
      // async function, so `await` and `return` work at its top level.
      const expr = await this.#evalAsync(vm, `(async () => (\n${code}\n))()`, started)
      if (expr.kind === 'ok') {
        value = expr.value
      } else if (expr.kind === 'syntax') {
        const stmt = await this.#evalAsync(vm, `${this.#statementBody(vm, code)}()`, started)
        if (stmt.kind === 'ok') value = stmt.value !== undefined ? stmt.value : this.#readResult(vm)
        else errorMsg = stmt.error
      } else {
        errorMsg = expr.error
      }
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e)
    } finally {
      // The run is over: any host call still in flight (or a continuation still queued in the VM) belongs to a dead
      // run and must not act. A timed-out snippet may still hold queued jobs that would resume inside the NEXT run and
      // be attributed to it, so a timeout also throws the context away (the next run starts with a fresh scope).
      run.cancelled = true
      if (this.#run === run) this.#run = undefined
      if (vm.alive) vm.runtime.removeInterruptHandler()
      if (errorMsg !== undefined && /^Stopped after/.test(errorMsg)) this.#discardContext()
    }

    const ms = Date.now() - started
    if (errorMsg !== undefined) {
      return { ok: false, printed: this.#printed, images: this.#images, error: errorMsg, ms }
    }
    return {
      ok: true,
      printed: this.#printed,
      images: this.#images,
      ...(value !== undefined ? { value } : {}),
      ms,
    }
  }

  /** Free the QuickJS context and runtime. The instance cannot run afterwards. */
  dispose(): void {
    if (this.#run) this.#run.cancelled = true
    this.#discardContext()
  }

  #discardContext(): void {
    const ctx = this.#context
    this.#context = undefined
    if (!ctx?.alive) return
    // Only the context is freed (as before): freeing the runtime asserts while a host promise handle is still alive.
    try {
      ctx.dispose()
    } catch {
      // A context torn down with a host promise still pending can refuse a clean free; it is unreachable either way.
    }
  }

  // --- internals --------------------------------------------------------------------------------------------------

  async #ensure(): Promise<{ vm: QuickJSContext; engine: Engine }> {
    const engine = await getEngine()
    if (this.#context) return { vm: this.#context, engine }
    const runtime = engine.qjs.newRuntime()
    runtime.setMemoryLimit(this.#limits.memoryBytes)
    runtime.setMaxStackSize(1 << 20)
    const vm = runtime.newContext()
    this.#context = vm
    this.#installConsole(vm)
    this.#installBridges(vm)
    return { vm, engine }
  }

  #installConsole(vm: QuickJSContext): void {
    const log = vm.newFunction('log', (...args: QuickJSHandle[]) => {
      const line = args.map((h) => this.#show(vm, h)).join(' ')
      this.#printedSize += line.length
      if (this.#printedSize <= this.#limits.printedMax) this.#printed.push(line)
    })
    const consoleObj = vm.newObject()
    vm.setProp(consoleObj, 'log', log)
    vm.setProp(consoleObj, 'error', log)
    vm.setProp(vm.global, 'console', consoleObj)
    log.dispose()
    consoleObj.dispose()

    const display = vm.newFunction('display', (refHandle: QuickJSHandle) => {
      const v = vm.dump(refHandle)
      if (this.#images.length < this.#limits.maxImages) this.#images.push(toImageRef(v))
    })
    vm.setProp(vm.global, 'display', display)
    display.dispose()

    const onNote = this.#onNote
    if (onNote) {
      const note = vm.newFunction('__dool2_note', (h: QuickJSHandle) => {
        const run = this.#run
        if (!run || run.cancelled) return
        let data: unknown
        try {
          data = vm.dump(h)
          if (JSON.stringify(data).length > 2_000) return
        } catch {
          return
        }
        try {
          onNote(data, run)
        } catch {
          // A failing listener never breaks the code run.
        }
      })
      vm.setProp(vm.global, '__dool2_note', note)
      note.dispose()
    }
  }

  #installBridges(vm: QuickJSContext): void {
    for (const name of Object.keys(BRIDGE_METHODS) as BridgeName[]) {
      const raw = vm.newObject()
      const methods = BRIDGE_METHODS[name]
      const impl = this.#bridges[name] as unknown as
        | Record<string, (...a: unknown[]) => Promise<unknown>>
        | undefined
      for (const method of Object.keys(methods)) {
        const meta = methods[method] as BridgeMethodMeta
        const fn = vm.newFunction(`${name}.${method}`, (...argHandles: QuickJSHandle[]) => {
          const args = argHandles.map((h) => vm.dump(h))
          // Tie the call to the run executing it right now; a call with no live run (a leftover continuation) is dead.
          const run = this.#run ?? { id: 'none', cancelled: true }
          const promise = vm.newPromise()
          this.#invoke(name, method, meta, impl, args, run).then(
            (res) => {
              if (!vm.alive) return
              const h = this.#push(vm, res)
              promise.resolve(h)
              if (h !== vm.undefined) h.dispose()
            },
            (err: unknown) => {
              if (!vm.alive) return
              const e = vm.newError(err instanceof Error ? err.message : String(err))
              promise.reject(e)
              e.dispose()
            },
          )
          // Pump the QuickJS job queue once the host settles, so an awaiting snippet continues.
          promise.settled.then(() => {
            if (vm.alive) vm.runtime.executePendingJobs()
          })
          return promise.handle
        })
        vm.setProp(raw, method, fn)
        fn.dispose()
      }
      vm.setProp(vm.global, `__raw_${name}`, raw)
      raw.dispose()
    }

    // Wrap each raw bridge in a read-only Proxy: writes throw, and `constructor`/`__proto__`/`prototype` are blocked
    // so there is no path from a host object back to the host realm's constructors.
    const boot = `(() => {
  const readonly = (target) =>
    new Proxy(target, {
      get(t, prop, receiver) {
        if (prop === 'constructor' || prop === '__proto__' || prop === 'prototype') {
          throw new Error('host objects are read-only')
        }
        return Reflect.get(t, prop, receiver)
      },
      set() { throw new Error('host objects are read-only') },
      defineProperty() { throw new Error('host objects are read-only') },
      deleteProperty() { throw new Error('host objects are read-only') },
      setPrototypeOf() { throw new Error('host objects are read-only') },
    })
  for (const name of ${JSON.stringify(Object.keys(BRIDGE_METHODS))}) {
    globalThis[name] = readonly(globalThis['__raw_' + name])
    delete globalThis['__raw_' + name]
  }
  // Keeps a snippet's top-level name visible to later calls: a live accessor into that run's scope. A name the
  // global object will not let go of (a built-in such as \`undefined\`) is left alone.
  const define = Object.defineProperty
  define(globalThis, '__dool2_bind', {
    value: (name, get, set) => {
      try {
        define(globalThis, name, { get, set, configurable: true, enumerable: true })
      } catch {}
    },
  })
})()`
    const r = vm.evalCode(boot, 'bootstrap.js')
    if (r.error) {
      const dumped = vm.dump(r.error)
      r.error.dispose()
      throw new Error(`sandbox bootstrap failed: ${JSON.stringify(dumped)}`)
    }
    r.value.dispose()
  }

  async #invoke(
    name: BridgeName,
    method: string,
    meta: BridgeMethodMeta,
    impl: Record<string, (...a: unknown[]) => Promise<unknown>> | undefined,
    args: unknown[],
    run: RunState,
  ): Promise<unknown> {
    // An optional hand the host did not attach: say so before anything is gated.
    if (!impl) throw new Error(`${name} is not available in this session`)
    const acting = isActingCall(meta, args)
    // A run past its deadline acts no more: refuse before the gate, and again after it (the gate may await).
    if (acting && run.cancelled) throw new Error(cancelledMessage(name, method))
    // Acting calls are reported to the gate seam before they run; a throw here stops the action.
    if (acting && meta.classify && this.#onAction) {
      await this.#onAction(meta.classify(args), run)
    }
    if (acting && run.cancelled) throw new Error(cancelledMessage(name, method))
    const fn = impl[method]
    if (typeof fn !== 'function') throw new Error(`bridge ${name}.${method} is not implemented`)
    return await fn.apply(impl, args)
  }

  /**
   * Drive an async snippet to completion. Returns `syntax` when the wrapper fails to compile (so the caller can try
   * the other form), `error` on a runtime error or the time limit, and `ok` with the resolved value otherwise.
   */
  async #evalAsync(vm: QuickJSContext, wrapped: string, started: number): Promise<EvalOutcome> {
    const res = vm.evalCode(wrapped, 'code.js')
    if (res.error) {
      const dumped = vm.dump(res.error) as { name?: string; message?: string } | string
      res.error.dispose()
      const name = typeof dumped === 'object' ? dumped.name : undefined
      const msg = this.#errMsg(dumped, started)
      return name === 'SyntaxError' ? { kind: 'syntax', error: msg } : { kind: 'error', error: msg }
    }

    const handle = res.value
    let settled: { error?: QuickJSHandle; value?: QuickJSHandle } | undefined
    let done = false
    vm.resolvePromise(handle).then(
      (r) => {
        settled = r
        done = true
      },
      () => {
        done = true
      },
    )
    // The deadline interrupt handler stops a synchronous runaway during executePendingJobs; this wall-clock guard
    // stops a snippet that awaits a host promise that never settles.
    while (!done) {
      vm.runtime.executePendingJobs()
      if (Date.now() - started > this.#limits.timeMs) break
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    handle.dispose()

    if (!settled) return { kind: 'error', error: `Stopped after ${this.#limits.timeMs / 1000} s` }
    if (settled.error) {
      const dumped = vm.dump(settled.error) as { name?: string; message?: string } | string
      settled.error.dispose()
      return { kind: 'error', error: this.#errMsg(dumped, started) }
    }
    const value = settled.value ? vm.dump(settled.value) : undefined
    settled.value?.dispose()
    return { kind: 'ok', value }
  }

  /**
   * The snippet as an uncalled async function expression. Its top-level names are bound onto `globalThis` as live
   * accessors into the function's scope (so later calls see and can reassign them, and a `const` stays constant),
   * and, when its last top-level statement is an expression, that expression is returned. Every prefix sits
   * on the wrapper's first line, so the snippet's own lines keep their numbers.
   */
  #statementBody(vm: QuickJSContext, code: string): string {
    const binds = topLevelNames(code)
      .filter((n) => !RESERVED.has(n))
      .map((n) => `__dool2_bind(${JSON.stringify(n)}, () => ${n}, (v) => { ${n} = v });`)
      .join(' ')
    const wrap = (body: string): string => `(async () => { ${binds}\n${body}\n})`
    for (const candidate of lastExpressionCandidates(code)) {
      if (this.#compiles(vm, wrap(candidate))) return wrap(candidate)
    }
    return wrap(code)
  }

  /** Whether `source` (an uncalled function expression, so nothing in it runs) compiles. */
  #compiles(vm: QuickJSContext, source: string): boolean {
    const r = vm.evalCode(source, 'check.js')
    if (r.error) {
      r.error.dispose()
      return false
    }
    r.value.dispose()
    return true
  }

  #readResult(vm: QuickJSContext): unknown {
    const r = vm.evalCode('globalThis.result', 'result.js')
    if (r.error) {
      r.error.dispose()
      return undefined
    }
    const v = vm.dump(r.value)
    r.value.dispose()
    return v
  }

  #show(vm: QuickJSContext, handle: QuickJSHandle): string {
    const v = vm.dump(handle)
    return typeof v === 'string' ? v : JSON.stringify(v)
  }

  /** Convert a host value to a QuickJS handle via JSON (only data, refs and text cross the boundary). */
  #push(vm: QuickJSContext, value: unknown): QuickJSHandle {
    if (value === undefined) return vm.undefined
    const r = vm.evalCode(`(${JSON.stringify(value)})`, 'value.js')
    return vm.unwrapResult(r)
  }

  #errMsg(
    dumped: { name?: string; message?: string; stack?: string; lineNumber?: number } | string,
    started: number,
  ): string {
    let base = typeof dumped === 'string' ? dumped : `${dumped.name ?? 'Error'}: ${dumped.message ?? ''}`
    const line = typeof dumped === 'object' ? snippetLine(dumped) : undefined
    if (line !== undefined) base += ` (line ${line})`
    const late = Date.now() - started >= this.#limits.timeMs || /interrupt/i.test(base)
    return late ? `Stopped after ${this.#limits.timeMs / 1000} s (${base})` : base
  }
}

interface RunState {
  readonly id: string
  cancelled: boolean
}

/** The snippet line an error points at: its first frame in the snippet (`code.js`), less the wrapper's lines. */
function snippetLine(err: { stack?: string; lineNumber?: number }): number | undefined {
  const m = typeof err.stack === 'string' ? /code\.js:(\d+)/.exec(err.stack) : null
  const raw = m ? Number(m[1]) : err.lineNumber
  if (raw === undefined || !Number.isFinite(raw)) return undefined
  const line = raw - WRAP_LINES
  return line >= 1 ? line : undefined
}

function cancelledMessage(name: string, method: string): string {
  return `${name}.${method} did not run: its code run already ended (time limit reached). Run it again in a new call.`
}

function toImageRef(v: unknown): ImageRef {
  if (typeof v === 'string') return { id: v }
  if (v && typeof v === 'object' && 'id' in v) {
    const o = v as { id: unknown; alt?: unknown }
    return { id: String(o.id), ...(typeof o.alt === 'string' ? { alt: o.alt } : {}) }
  }
  return { id: String(v) }
}
