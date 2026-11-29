// How a subscription CLI is given Dool2's tools: over an MCP server. The CLI runs the official binary and has no way
// to take an inline tool list (unlike the API-key path), but both Claude Code and Codex can attach an MCP stdio
// server by config. So the daemon stands up an MCP server bound to the engine's tool handler (sandbox + gate) and
// points the CLI at it; the model then sees `code` and its calls round-trip to the engine and back.
//
// A connector turns a handler into a running server plus the exact CLI config to reach it. The default connector uses
// a local socket (the daemon side) + a tiny stdio bridge the CLI spawns (see @dool2/mcp-server socket.ts), so the
// handler never leaves the daemon process. Tests inject their own connector over an in-memory transport. The exact
// flags each CLI needs live here, in one place, so a CLI change is a one-line edit.

import { TOOLS, type ToolHandler } from '@dool2/core'
import { createMcpSocketServer, stdioBridgePath } from '@dool2/mcp-server'

/** The MCP server name Dool2 registers with each CLI. Tools appear to the model namespaced as `mcp__dool2__<tool>`. */
export const DOOL2_MCP_SERVER_NAME = 'dool2'

/** The namespaced tool names to allow, so the CLI may call the few Dool2 tools without an interactive prompt. */
export function mcpAllowedToolNames(): string[] {
  return TOOLS.map((t) => `mcp__${DOOL2_MCP_SERVER_NAME}__${t.name}`)
}

/**
 * A running MCP server for one CLI turn, plus the command the CLI spawns as its stdio MCP server to reach it. The
 * per-CLI arg builders (claudeMcpArgs / codexMcpArgs) turn this into the CLI's own flags.
 */
export interface McpBinding {
  /** The executable the CLI launches as its stdio MCP server (the byte-pump bridge). */
  command: string
  /** The arguments to that command (the bridge script, the daemon socket endpoint, and the path of the 0600 per-turn token file). */
  args: string[]
  /** Stop the server and release the socket. Called when the turn ends. */
  close(): Promise<void> | void
}

/** Turn a tool handler into a running MCP server + the CLI command to reach it. Injected so tests mock the transport. */
export type McpConnector = (handler: ToolHandler) => Promise<McpBinding>

/**
 * The production connector: open a local socket MCP server bound to `handler`, and hand back the stdio-bridge command
 * the CLI will spawn to connect. The handler (and its sandbox + gate) stays in the daemon; the bridge only pumps bytes.
 */
export const defaultMcpConnector: McpConnector = async (handler) => {
  const server = await createMcpSocketServer(handler)
  return {
    command: process.execPath,
    args: [stdioBridgePath(), server.endpoint, server.tokenFile],
    close: () => server.close(),
  }
}

/** The inline MCP config JSON for a stdio server, as Claude Code's `--mcp-config` accepts it. */
function mcpConfigJson(binding: McpBinding): string {
  return JSON.stringify({
    mcpServers: {
      [DOOL2_MCP_SERVER_NAME]: { type: 'stdio', command: binding.command, args: binding.args },
    },
  })
}

/**
 * Claude Code flags to attach the MCP server (verified against Claude Code 2.x `claude --help`): load our server from
 * inline JSON, ignore any other MCP config, turn OFF every built-in tool (`--tools ""`) so Dool2 acts only through its
 * own gated hands — never Claude Code's shell/file/web tools (AGENTS.md: the agent's own shell, file and web features
 * are off) — and allow exactly the few Dool2 MCP tools so no per-call prompt appears. Without `--tools ""` the model
 * keeps Claude Code's native Bash/Read/Edit/WebFetch and answers as a coding agent, bypassing the Dool2 gate.
 */
export function claudeMcpArgs(binding: McpBinding): string[] {
  return [
    '--mcp-config',
    mcpConfigJson(binding),
    '--strict-mcp-config',
    '--tools',
    '',
    '--allowedTools',
    ...mcpAllowedToolNames(),
  ]
}

/**
 * Codex flags to attach the MCP server via its `-c key=value` config overrides (TOML paths under `mcp_servers.<name>`).
 * Kept here as the single source so a Codex change is a one-line edit. `required=true` makes Codex fail to start when
 * Dool2's tools cannot (never a run with no Dool2 tools). `default_tools_approval_mode="approve"` lets Dool2's tools run
 * without Codex's own approval step: Dool2 asks the person itself (approval cards, the phone signature), and under
 * `approval_policy="never"` Codex otherwise fails every call it would have asked about (checked on Codex 0.169.0).
 */
export function codexMcpArgs(binding: McpBinding): string[] {
  const base = `mcp_servers.${DOOL2_MCP_SERVER_NAME}`
  return [
    '-c',
    `${base}.command=${JSON.stringify(binding.command)}`,
    '-c',
    `${base}.args=${JSON.stringify(binding.args)}`,
    '-c',
    `${base}.required=true`,
    '-c',
    `${base}.default_tools_approval_mode="approve"`,
  ]
}

/**
 * The tool server of a resident program (one per program start, not per turn). The CLI attaches its MCP servers when
 * it starts, so the server must outlive a turn; but each turn brings its own handler (a fresh sandbox + gate), so the
 * server routes every call to the handler of the turn running now. A call that arrives between turns is refused.
 *
 * The socket, its private 0700 folder and the 0600 token file are made by `open()` for one program and removed by
 * `close()`, so a program started again (crash, idle, a new segment) always gets a fresh endpoint and a fresh token.
 */
export class SessionMcp {
  #handler: ToolHandler | undefined
  #binding: McpBinding | undefined

  constructor(private readonly connector: McpConnector) {}

  /** Route calls to this turn's handler (undefined: no turn runs, calls are refused). */
  use(handler: ToolHandler | undefined): void {
    this.#handler = handler
  }

  /** Start a fresh server for a new program (closing the previous one) and return how the CLI reaches it. */
  async open(): Promise<McpBinding> {
    await this.close()
    this.#binding = await this.connector(async (call) => {
      const h = this.#handler
      if (!h)
        return {
          id: call.id,
          content: 'Error: no turn is running, so this tool call was not run.',
          isError: true,
        }
      return h(call)
    })
    return this.#binding
  }

  /** Stop the server and remove its folder and token. Idempotent. */
  async close(): Promise<void> {
    const b = this.#binding
    this.#binding = undefined
    if (b) await b.close()
  }
}
