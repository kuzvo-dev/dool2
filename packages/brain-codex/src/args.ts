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

/**
 * The fixed, non-interactive JSON-stream flags. `--skip-git-repo-check` lets it run outside a git repo;
 * `--ignore-user-config` skips the person's config.toml (their MCP servers, hooks, instructions) while the sign-in
 * still comes from their CODEX_HOME (its own help text, 0.172.0); `--ephemeral` keeps the one-off run out of their
 * session history.
 */
export const CODEX_EXEC_FLAGS = [
  'exec',
  '--json',
  '--skip-git-repo-check',
  '--ignore-user-config',
  '--ephemeral',
] as const

/**
 * Turn OFF Codex's own hands so it acts only through Dool2's gated MCP tools (AGENTS.md: the agent's own shell, file
 * and web features are off; ADR 0003, 0078). Codex's own `-c` config overrides, checked on codex-cli 0.172.0 by
 * reading the request it sent to a local stand-in for the model: no shell or exec tool, no web search, a read-only
 * sandbox, never an approval prompt, no sub-agents, goals, sleep timer, image viewer (it reads any picture on the PC),
 * image generator, browser or computer use, ask-the-user tool, connectors (apps), plugins, tool suggestions or
 * memories. Codex ignores `-c` keys it does not know (a warning), so another build degrades instead of failing.
 *
 * Which built-in tools a model gets is also decided per model in Codex's catalog (newer models run every tool from a
 * JavaScript `exec` tool there): that part is turned off by Dool2's own copy of the catalog (catalog.ts,
 * `model_catalog_json`, added per program). Behind both, any built-in item still ends the turn (appmap.ts, parse.ts).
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
  'features.image_generation=false',
  '-c',
  'features.browser_use=false',
  '-c',
  'features.browser_use_external=false',
  '-c',
  'features.in_app_browser=false',
  '-c',
  'features.computer_use=false',
  '-c',
  'features.apps=false',
  '-c',
  'features.plugins=false',
  '-c',
  'features.tool_suggest=false',
  '-c',
  'features.memories=false',
  '-c',
  'features.skill_mcp_dependency_install=false',
  '-c',
  'tools.experimental_request_user_input={enabled=false}',
] as const

/**
 * Keep the person's own Codex setup out of Dool2's thread (ADR 0078, after 0071 for Claude). Checked on 0.172.0 with a
 * test home holding a hook, a skill, developer instructions and an MCP server: hooks are off (`hooks/list` empty),
 * the skill list and Codex's notes about permissions, apps and collaboration modes leave the prompt
 * (`debug prompt-input`). Dool2's developer instructions replace the person's on the thread; their MCP servers are
 * turned off per thread (session.ts). The sign-in is untouched: CODEX_HOME stays the person's own.
 */
export const CODEX_ISOLATION_FLAGS = [
  '-c',
  'features.hooks=false',
  '-c',
  'skills.include_instructions=false',
  '-c',
  'include_permissions_instructions=false',
  '-c',
  'include_apps_instructions=false',
  '-c',
  'include_collaboration_mode_instructions=false',
] as const

/** The `-c` override that points Codex at Dool2's copy of its model catalog (catalog.ts). */
export function catalogFlags(path: string | undefined): string[] {
  return path ? ['-c', `model_catalog_json=${JSON.stringify(path)}`] : []
}

/**
 * The argv of a resident `codex app-server` (after the binary): stdio JSON-RPC, the lockdown and isolation
 * overrides, Dool2's catalog and the Dool2 tool server. The model and instructions go in per thread and per turn.
 */
export function buildCodexAppServerArgs(opts: CodexBrainOptions, binding?: McpBinding): string[] {
  return [
    'app-server',
    ...CODEX_LOCKDOWN_FLAGS,
    ...CODEX_ISOLATION_FLAGS,
    ...catalogFlags(opts.catalogPath),
    ...(binding ? codexMcpArgs(binding) : []),
  ]
}

/** Build the argv for one turn. A pure function, pinned by tests. The trailing '-' reads the prompt from stdin. */
export function buildCodexArgs(input: TurnInput, opts: CodexBrainOptions): string[] {
  const out: string[] = [
    ...CODEX_EXEC_FLAGS,
    ...CODEX_LOCKDOWN_FLAGS,
    ...CODEX_ISOLATION_FLAGS,
    ...catalogFlags(opts.catalogPath),
  ]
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
