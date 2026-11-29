// How Dool2 runs the official `codex` CLI, unmodified, for one non-interactive turn. These are the CLI's own
// documented flags for its JSON event mode; nothing here forges identity (no env override, no user agent, no client
// id). Dool2 never handles Codex's sign-in or tokens — the binary owns that (sign in with `codex login`).
//
// `codex exec --json` runs one task non-interactively and prints its event stream as JSONL, then exits. The prompt is
// read from stdin (`-`), which is where Dool2 writes the system prompt plus the transcript. The daemon pins the Codex
// version and exposes the few @dool2/core tools through its own MCP server; the tool-call events that come back are
// mapped by parse.ts. The exact flag/event names are verified against that pinned build.

import { codexMcpArgs, type McpBinding, renderTranscript } from '@dool2/brain-cli-util'
import type { TurnInput } from '@dool2/core'
import type { CodexBrainOptions } from './types.js'

/** The binary Dool2 looks for and runs unmodified. */
export const CODEX_BINARY = 'codex'

/** The fixed, non-interactive JSON-stream flags. `--skip-git-repo-check` lets it run outside a git repo. */
export const CODEX_EXEC_FLAGS = ['exec', '--json', '--skip-git-repo-check'] as const

/**
 * Turn OFF Codex's own hands so it acts only through Dool2's gated MCP tools (AGENTS.md: the agent's own shell, file
 * and web features are off). These are Codex's own `-c` config overrides, the same set Dool2's earlier app-server
 * adapter checked against Codex 0.169.0 by reading the tool list Codex sent to a stand-in model: no shell tool, no web
 * search, a read-only sandbox, never an interactive approval prompt, no sub-agents, goals, sleep timer, image viewer
 * (it reads any picture on the PC) or ask-the-user tool. Codex ignores `-c` keys it does not know (a warning, not an
 * error), so an older or newer build degrades instead of failing to start.
 *
 * This is defence in depth, not the boundary. Which built-in tools a model gets is also decided per model in Codex's
 * model catalog (newer models run a JavaScript `exec` tool and a file-patch tool there), and its resumable exec tool
 * ignores user opt-outs, so flags alone cannot remove every built-in hand. parse.ts therefore aborts the turn on any
 * built-in shell / file / web / sub-agent event, and the brain is experimental (opt-in only).
 */
export const CODEX_LOCKDOWN_FLAGS = [
  '-c',
  'features.shell_tool=false',
  '-c',
  'features.unified_exec=false',
  '-c',
  'web_search="disabled"',
  '-c',
  'sandbox_mode="read-only"',
  '-c',
  'approval_policy="never"',
  '-c',
  'features.multi_agent=false',
  '-c',
  'features.multi_agent_v2.disable_native_tools=true',
  '-c',
  'features.goals=false',
  '-c',
  'features.sleep_tool=false',
  '-c',
  'features.view_image=false',
  '-c',
  'tools.experimental_request_user_input={enabled=false}',
] as const

/**
 * The argv of a resident `codex app-server` (after the binary): stdio JSON-RPC, the same lockdown overrides as a
 * per-round turn, and the Dool2 tool server. The model and instructions go in per thread and per turn, not here.
 */
export function buildCodexAppServerArgs(_opts: CodexBrainOptions, binding?: McpBinding): string[] {
  return ['app-server', ...CODEX_LOCKDOWN_FLAGS, ...(binding ? codexMcpArgs(binding) : [])]
}

/** Build the argv for one turn. A pure function, pinned by tests. The trailing '-' reads the prompt from stdin. */
export function buildCodexArgs(input: TurnInput, opts: CodexBrainOptions): string[] {
  const out: string[] = [...CODEX_EXEC_FLAGS, ...CODEX_LOCKDOWN_FLAGS]
  // A per-request model (a side job on the small model, ADR 0051) wins over the configured one.
  const model = input.model || opts.model
  if (model) out.push('--model', model)
  out.push('-')
  return out
}

/** The stdin payload: the system prompt (Codex exec has no separate system flag) followed by the transcript. */
export function buildCodexStdin(input: TurnInput): string {
  const transcript = renderTranscript(input)
  return input.system ? `${input.system}\n\n${transcript}` : transcript
}
