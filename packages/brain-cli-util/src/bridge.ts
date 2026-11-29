// The shared child-process stream bridge. Both CLI brains drive the exact same lifecycle through a thin per-CLI
// parser: spawn the official binary, write the prompt to stdin, read stdout as framed JSON lines, map each line to
// TurnEvents, and guarantee the turn ends with exactly one turn_end (handling a mid-stream exit or error).
//
// This is the only place that owns the process; the parsers are pure (lines in, TurnEvents out), so they are trivial
// to test with a fake child. No forged identity lives here: the binary and its args are passed straight through.

import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Brain, BrainId } from '@dool2/brains'
import type { RunHandle, ToolHandler, TurnEvent, TurnInput } from '@dool2/core'
import { defaultMcpConnector, type McpBinding, type McpConnector } from './mcp.js'
import { defaultSpawn, which as defaultWhich } from './spawn.js'
import type { CliBrainBaseOptions, CliStreamParser, MakeParserOptions, SpawnCli } from './types.js'

/**
 * A stable, empty working directory for the CLI child. Never the daemon's own cwd: a coding CLI (Claude Code) reads a
 * CLAUDE.md, git state, and file listing from its cwd and folds that into its context, which would leak whatever
 * project the daemon runs in into Dool2's answers. An empty temp folder has none of that. Best-effort mkdir.
 */
let neutralCwdPath: string | undefined
export function neutralCwd(): string {
  if (!neutralCwdPath) {
    neutralCwdPath = join(tmpdir(), 'dool2-brain-cwd')
    try {
      mkdirSync(neutralCwdPath, { recursive: true })
    } catch {}
  }
  return neutralCwdPath
}

/** Run one turn against a CLI: spawn, feed stdin, stream stdout lines through `parser`, end with one turn_end. */
export async function* runCli(args: {
  spawn: SpawnCli
  command: string
  argv: string[]
  parser: CliStreamParser
  stdin?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  cwd?: string
}): AsyncIterable<TurnEvent> {
  const proc = args.spawn(args.command, args.argv, {
    ...(args.stdin !== undefined ? { stdin: args.stdin } : {}),
    ...(args.env ? { env: args.env } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
    ...(args.cwd ? { cwd: args.cwd } : {}),
  })
  let ended = false
  try {
    for await (const line of proc.lines) {
      let obj: unknown
      try {
        obj = JSON.parse(line)
      } catch {
        // A non-JSON line (a stray log) is skipped, like the pi brain skips a bad SSE line.
        continue
      }
      for (const ev of args.parser.push(obj)) {
        yield ev
        if (ev.kind === 'turn_end') ended = true
      }
      if (ended) break
    }
    const exit = await proc.exit
    if (!ended) {
      // The stream closed (or the process died) without a terminal event: the parser decides done vs error from the
      // exit code and what it saw. A nonzero exit or spawn error always lands as turn_end 'error'.
      for (const ev of args.parser.end(exit)) yield ev
    }
  } finally {
    // If the consumer broke early (the daemon aborted, or we stopped at a tool call), stop the child.
    proc.kill()
  }
}

function pick(opts: CliBrainBaseOptions) {
  return {
    spawn: opts.spawn ?? defaultSpawn,
    which: opts.which ?? defaultWhich,
  }
}

/** The MCP connector to use for this run: none without a handler or when explicitly disabled, else the default. */
function resolveConnector(
  opts: CliBrainBaseOptions,
  tools: ToolHandler | undefined,
): McpConnector | undefined {
  if (!tools || opts.mcpConnector === false) return undefined
  return opts.mcpConnector ?? defaultMcpConnector
}

/** What a specific CLI brain supplies on top of the shared lifecycle. */
export interface CliBrainSpec {
  id: BrainId
  label: string
  /** The official binary name to resolve when no binPath is given, e.g. 'claude' or 'codex'. */
  binaryName: string
  /** Build the argv for one non-interactive, stream-json turn. Pure, so it is pinned by tests. */
  buildArgs(input: TurnInput, opts: CliBrainBaseOptions): string[]
  /** Build the stdin payload (the prompt / transcript) for one turn, or undefined to pass nothing on stdin. */
  buildStdin(input: TurnInput): string | undefined
  /** A fresh per-turn parser from the CLI's stream-json to TurnEvents. `toolsViaMcp` set when an MCP server is attached. */
  makeParser(opts?: MakeParserOptions): CliStreamParser
  /** Extra CLI flags to attach the MCP tool server for this run. Pure, so it is pinned by tests. */
  mcpArgs(binding: McpBinding): string[]
  /** The official, offline-safe status command used by the default login probe, e.g. ['auth', 'status']. */
  statusArgs: string[]
  /** Decide logged-in from the status command's output. */
  parseStatus(out: string, code: number | null): boolean
}

/**
 * Build a Brain that runs an official CLI unmodified. ready() finds the binary (no paid turn) and runs the CLI's own
 * cheap status command; run() maps TurnInput to the CLI's input and streams its JSON back as TurnEvents.
 */
export function createCliBrain(spec: CliBrainSpec, opts: CliBrainBaseOptions = {}): Brain {
  const { spawn, which } = pick(opts)

  async function resolveBin(): Promise<string | undefined> {
    return opts.binPath ?? (await which(spec.binaryName))
  }

  const defaultLoginProbe = async (binPath: string): Promise<boolean> => {
    // Cheap and offline-safe: the official status command, never a paid turn. Any failure counts as not-ready.
    const proc = spawn(binPath, spec.statusArgs, {})
    let out = ''
    try {
      for await (const line of proc.lines) out += `${line}\n`
    } catch {}
    const { code, stderrTail } = await proc.exit
    return spec.parseStatus(out + stderrTail, code)
  }

  return {
    id: spec.id,
    label: spec.label,
    // Each turn is its own program with its own tool server; a sub-agent still gets an instance of its own (ADR 0076).
    subAgent: () => createCliBrain(spec, opts),

    async ready(): Promise<boolean> {
      const bin = await resolveBin()
      if (!bin) return false
      const probe = opts.loginProbe ?? defaultLoginProbe
      try {
        return await probe(bin)
      } catch {
        return false
      }
    },

    async *run(input: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
      const bin = await resolveBin()
      if (!bin) {
        yield { kind: 'turn_end', stop: 'error' }
        return
      }

      // If the engine handed us a tool handler and MCP is enabled, stand up the MCP server and attach it to the CLI,
      // so the model can call Dool2's tools and each call round-trips to that handler (sandbox + gate). Otherwise the
      // legacy path: a tool-use ends the turn and the engine runs the tool and re-invokes.
      const connector = resolveConnector(opts, handle.tools)
      const binding = connector ? await connector(handle.tools as ToolHandler) : undefined
      const argv = binding
        ? [...spec.buildArgs(input, opts), ...spec.mcpArgs(binding)]
        : spec.buildArgs(input, opts)
      const parser = spec.makeParser(binding ? { toolsViaMcp: true } : undefined)

      // A controller the finally aborts: if the daemon stops reading early (it called handle.abort and broke the
      // loop), this cancels the child. The bridge also kills it in its own finally.
      const controller = new AbortController()
      // The engine's abort (ADR 0049) ends the child at once, even while it is thinking between lines.
      const onAbort = (): void => controller.abort()
      handle.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        yield* runCli({
          spawn,
          command: bin,
          argv,
          parser,
          ...(spec.buildStdin(input) !== undefined ? { stdin: spec.buildStdin(input) } : {}),
          signal: controller.signal,
          cwd: opts.cwd ?? neutralCwd(),
        })
      } finally {
        handle.signal?.removeEventListener('abort', onAbort)
        controller.abort()
        if (binding) await binding.close()
      }
    },
  }
}
