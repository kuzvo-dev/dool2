// createClaudeBrain: a Brain that runs the OFFICIAL `claude` CLI unmodified and bridges its stream into the shared
// TurnEvent shape. Dool2 spawns the binary the user installed, talks to it over its documented stream-json interface,
// and never touches its sign-in or tokens — there is no forged user agent and no client id. ready() finds the binary
// and runs the CLI's own cheap `auth status` (offline-safe, no paid turn); run() maps a TurnInput to one turn.

import { claudeMcpArgs, createCliBrain, which as defaultWhich } from '@dool2/brain-cli-util'
import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { buildClaudeArgs, buildClaudeStdin, CLAUDE_BINARY } from './args.js'
import { makeClaudeParser } from './parse.js'
import { ResidentClaude } from './resident.js'
import type { ClaudeBrainOptions } from './types.js'

/** Read `claude auth status` output (JSON) to decide logged-in. Any unparseable/empty output counts as not logged in. */
export function claudeLoggedIn(out: string, code: number | null): boolean {
  if (code !== 0 && code !== null) return false
  try {
    const auth = JSON.parse(out.trim() || '{}') as { loggedIn?: boolean; authMethod?: string }
    return auth.loggedIn === true && auth.authMethod !== 'none'
  } catch {
    // Older CLIs print plain text; treat an explicit "not logged in" as false, anything else as logged in.
    return !/not logged in|logged out|please run .*login/i.test(out)
  }
}

/**
 * Whether turns run on a resident program (ADR 0054): on by default, off with `resident: false`, and off when the
 * tool server is disabled (the legacy end-the-round path) or when a test injected only the per-round `spawn`.
 */
function residentEnabled(opts: ClaudeBrainOptions): boolean {
  if (opts.resident === false || opts.mcpConnector === false) return false
  return opts.resident === true || opts.spawnStream !== undefined || opts.spawn === undefined
}

export function createClaudeBrain(opts: ClaudeBrainOptions = {}): Brain {
  const now = opts.now ?? (() => performance.now())
  const perRound = createCliBrain(
    {
      id: 'claude',
      label: 'Claude Code',
      binaryName: CLAUDE_BINARY,
      buildArgs: buildClaudeArgs,
      buildStdin: buildClaudeStdin,
      makeParser: (o) => makeClaudeParser({ ...o, measure: { now } }),
      mcpArgs: claudeMcpArgs,
      statusArgs: ['auth', 'status'],
      parseStatus: claudeLoggedIn,
    },
    opts,
  )
  if (!residentEnabled(opts)) {
    // Each round is its own program already; a sub-agent gets a brain of its own all the same (ADR 0072).
    return { ...perRound, subAgent: () => createClaudeBrain(withoutFork(opts)) }
  }

  let resident: ResidentClaude | undefined
  const which = opts.which ?? defaultWhich
  return {
    ...perRound,
    async *run(input: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
      // Without Dool2 tools for this turn, or while the program is busy with another conversation's turn, run per round.
      if (!handle.tools || resident?.busy) {
        yield* perRound.run(input, handle)
        return
      }
      if (!resident) {
        const bin = opts.binPath ?? (await which(CLAUDE_BINARY))
        if (!bin) {
          yield { kind: 'turn_end', stop: 'error' }
          return
        }
        resident ??= new ResidentClaude(bin, opts)
      }
      yield* resident.run(input, handle)
    },
    async prewarm({ system }) {
      // Best effort (ADR 0073): no binary, a busy program or a failed start leaves the next message to start it.
      try {
        if (!resident) {
          const bin = opts.binPath ?? (await which(CLAUDE_BINARY))
          if (!bin) return
          resident ??= new ResidentClaude(bin, opts)
        }
        await resident.prewarm(system)
      } catch {}
    },
    async close() {
      await resident?.close()
      resident = undefined
    },
    subAgent({ kind }) {
      // A program and tool server of its own (ADR 0072). A work fork continues a copy of this conversation; an
      // explore starts fresh (the engine asks for the small model per request).
      const fork = kind === 'work' ? resident?.forkPoint() : undefined
      return createClaudeBrain({ ...withoutFork(opts), ...(fork ? { forkFrom: fork } : {}) })
    },
  }
}

function withoutFork(opts: ClaudeBrainOptions): ClaudeBrainOptions {
  const { forkFrom: _drop, ...rest } = opts
  return rest
}
