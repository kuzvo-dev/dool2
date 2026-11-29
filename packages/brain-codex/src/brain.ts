// createCodexBrain: a Brain that runs the OFFICIAL `codex` CLI unmodified and bridges its stream into the shared
// TurnEvent shape. Dool2 spawns the binary the user installed and never touches its sign-in or tokens — there is no
// forged user agent and no client id. ready() finds the binary and runs the CLI's own cheap `login status`
// (offline-safe, no paid turn).
//
// Turns run on a resident `codex app-server` (session.ts, resident.ts): one program and one thread per conversation
// segment, with steering and the stop button mapped to `turn/steer` and `turn/interrupt`. Without Dool2 tools for the
// turn, while the resident program is busy with another conversation, or with `resident: false`, a turn runs as one
// `codex exec --json` (the per-round fallback, same lifecycle as @dool2/brain-claude's, see @dool2/brain-cli-util).

import { codexMcpArgs, createCliBrain, defaultSpawn, which as defaultWhich } from '@dool2/brain-cli-util'
import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { buildCodexArgs, buildCodexStdin, CODEX_BINARY } from './args.js'
import { writeOnlyDool2Catalog } from './catalog.js'
import { checkOnlyDool2, foreignMcpOff } from './isolation.js'
import { makeCodexParser } from './parse.js'
import { ResidentCodex } from './resident.js'
import type { CodexBrainOptions } from './types.js'

/** Read `codex login status` output to decide logged-in: a clean exit with no "not logged in" line. */
export function codexLoggedIn(out: string, code: number | null): boolean {
  if (code !== 0 && code !== null) return false
  return !/not logged in|logged out|please run .*login/i.test(out)
}

/**
 * The Codex brain is experimental: Codex's built-in exec and patch tools cannot be fully switched off by a user, so
 * Dool2 relies on the read-only sandbox plus aborting the turn on any built-in tool event (parse.ts). The daemon only
 * builds it on an explicit opt-in; it is never offered by default.
 */
export const CODEX_BRAIN_EXPERIMENTAL = true

/** Whether turns run on a resident app-server: on by default, off with `resident: false` or without a tool server. */
function residentEnabled(opts: CodexBrainOptions): boolean {
  if (opts.resident === false || opts.mcpConnector === false) return false
  return opts.resident === true || opts.spawnStream !== undefined || opts.spawn === undefined
}

export function createCodexBrain(input: CodexBrainOptions = {}): Brain {
  const which = input.which ?? defaultWhich
  // Dool2's model catalog, written once per brain (tried again after a failure). Without it Codex does not start.
  const writeCatalog =
    input.catalog ?? ((bin: string) => writeOnlyDool2Catalog(bin, input.spawn ?? defaultSpawn))
  let catalog: Promise<string> | undefined
  const catalogFor = (bin: string): Promise<string | undefined> => {
    if (!catalog) {
      catalog = writeCatalog(bin)
      catalog.catch(() => {
        catalog = undefined
      })
    }
    return catalog.catch(() => undefined)
  }
  // Read when a program starts: the catalog path is known by then.
  const opts: CodexBrainOptions = {
    threadConfig: foreignMcpOff,
    checkThread: checkOnlyDool2,
    ...input,
  }
  const perRound = createCliBrain(
    {
      id: 'codex',
      label: 'Codex',
      binaryName: CODEX_BINARY,
      buildArgs: (turn, o) => buildCodexArgs(turn, { ...o, catalogPath: opts.catalogPath }),
      buildStdin: buildCodexStdin,
      makeParser: (parserOpts) =>
        makeCodexParser({
          ...parserOpts,
          ...(opts.onPolicyViolation ? { onPolicyViolation: opts.onPolicyViolation } : {}),
        }),
      mcpArgs: codexMcpArgs,
      statusArgs: ['login', 'status'],
      parseStatus: codexLoggedIn,
    },
    opts,
  )
  /** Find the binary and Dool2's catalog for it; undefined when either is missing (the turn ends in error). */
  const prepare = async (): Promise<string | undefined> => {
    const bin = opts.binPath ?? (await which(CODEX_BINARY))
    if (!bin) return undefined
    const path = opts.catalogPath ?? (await catalogFor(bin))
    if (!path) return undefined
    opts.catalogPath = path
    return bin
  }
  async function* perRoundRun(turn: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
    if (!(await prepare())) {
      yield { kind: 'turn_end', stop: 'error' }
      return
    }
    yield* perRound.run(turn, handle)
  }

  /** A sub-agent's options: this brain's, without its fork, reusing the catalog already written. */
  const child = (): CodexBrainOptions => ({
    ...withoutFork(input),
    ...(opts.catalogPath ? { catalogPath: opts.catalogPath } : {}),
  })

  if (!residentEnabled(opts)) {
    return { ...perRound, run: perRoundRun, subAgent: () => createCodexBrain(child()) }
  }

  let resident: ResidentCodex | undefined
  const ensure = async (): Promise<ResidentCodex | undefined> => {
    if (resident) return resident
    const bin = await prepare()
    if (!bin) return undefined
    resident ??= new ResidentCodex(bin, opts)
    return resident
  }
  return {
    ...perRound,
    async *run(turn: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
      if (!handle.tools || resident?.busy) {
        yield* perRoundRun(turn, handle)
        return
      }
      const r = await ensure()
      if (!r) {
        yield { kind: 'turn_end', stop: 'error' }
        return
      }
      yield* r.run(turn, handle)
    },
    async prewarm({ system }) {
      // Best effort (ADR 0073): no binary, a busy program or a failed start leaves the next message to start it.
      try {
        await (await ensure())?.prewarm(system)
      } catch {}
    },
    async close() {
      await resident?.close()
      resident = undefined
    },
    subAgent({ kind }) {
      // A program, thread and tool server of its own (ADR 0076). A work sub-agent continues a copy of this thread
      // (`thread/fork`); an explore starts fresh.
      const fork = kind === 'work' ? resident?.forkPoint() : undefined
      return createCodexBrain({ ...child(), ...(fork ? { forkFrom: fork } : {}) })
    },
  }
}

function withoutFork(opts: CodexBrainOptions): CodexBrainOptions {
  const { forkFrom: _drop, ...rest } = opts
  return rest
}
