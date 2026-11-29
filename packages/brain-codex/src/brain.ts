// createCodexBrain: a Brain that runs the OFFICIAL `codex` CLI unmodified and bridges its stream into the shared
// TurnEvent shape. Dool2 spawns the binary the user installed and never touches its sign-in or tokens — there is no
// forged user agent and no client id. ready() finds the binary and runs the CLI's own cheap `login status`
// (offline-safe, no paid turn).
//
// Turns run on a resident `codex app-server` (session.ts, resident.ts): one program and one thread per conversation
// segment, with steering and the stop button mapped to `turn/steer` and `turn/interrupt`. Without Dool2 tools for the
// turn, while the resident program is busy with another conversation, or with `resident: false`, a turn runs as one
// `codex exec --json` (the per-round fallback, same lifecycle as @dool2/brain-claude's, see @dool2/brain-cli-util).

import { codexMcpArgs, createCliBrain, which as defaultWhich } from '@dool2/brain-cli-util'
import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { buildCodexArgs, buildCodexStdin, CODEX_BINARY } from './args.js'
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

export function createCodexBrain(opts: CodexBrainOptions = {}): Brain {
  const perRound = createCliBrain(
    {
      id: 'codex',
      label: 'Codex',
      binaryName: CODEX_BINARY,
      buildArgs: buildCodexArgs,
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
  if (!residentEnabled(opts)) {
    return { ...perRound, subAgent: () => createCodexBrain(withoutFork(opts)) }
  }

  let resident: ResidentCodex | undefined
  const which = opts.which ?? defaultWhich
  const ensure = async (): Promise<ResidentCodex | undefined> => {
    if (resident) return resident
    const bin = opts.binPath ?? (await which(CODEX_BINARY))
    if (!bin) return undefined
    resident ??= new ResidentCodex(bin, opts)
    return resident
  }
  return {
    ...perRound,
    async *run(input: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
      if (!handle.tools || resident?.busy) {
        yield* perRound.run(input, handle)
        return
      }
      const r = await ensure()
      if (!r) {
        yield { kind: 'turn_end', stop: 'error' }
        return
      }
      yield* r.run(input, handle)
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
      return createCodexBrain({ ...withoutFork(opts), ...(fork ? { forkFrom: fork } : {}) })
    },
  }
}

function withoutFork(opts: CodexBrainOptions): CodexBrainOptions {
  const { forkFrom: _drop, ...rest } = opts
  return rest
}
