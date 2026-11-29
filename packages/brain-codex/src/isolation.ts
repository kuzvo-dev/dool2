// Keep the person's own MCP servers out of Dool2's Codex thread (ADR 0078). `-c` overrides merge into the person's
// `mcp_servers` table instead of replacing it (checked on 0.172.0 with `codex mcp list`), and the app-server has no
// flag to skip config.toml. A thread takes per-thread config, though, and `mcp_servers.<name>.enabled=false` there
// turns a server off for that thread (`mcpServerStatus/list` then reports it `disabled`). So, per program:
//   1. `config/read` lists the effective MCP servers; every one but Dool2's is turned off in the thread's config;
//   2. after the thread starts, `mcpServerStatus/list` must show no server but Dool2's that is not `disabled`, or the
//      program is ended (fail closed: a server whose name cannot be addressed, a plugin's or a new kind of server).
// The person's own global AGENTS.md cannot be turned off without moving CODEX_HOME, which holds their sign-in, so it
// stays; the thread reports it in `instructionSources` and Dool2 logs that one is loaded (never its content).

import { DOOL2_MCP_SERVER_NAME } from '@dool2/brain-cli-util'
import type { JsonRpcClient } from './rpc.js'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null
type Rpc = Pick<JsonRpcClient, 'request'>

/** A server name that is safe to put in a dotted config key. */
const PLAIN_NAME = /^[A-Za-z0-9_-]+$/

/** The thread config that turns off every MCP server in the program's effective config except Dool2's. */
export async function foreignMcpOff(rpc: Rpc): Promise<Record<string, unknown>> {
  const read = await rpc.request<Json>('config/read', {})
  const config = isObj(read) && isObj(read.config) ? read.config : {}
  const servers = isObj(config.mcp_servers) ? Object.keys(config.mcp_servers) : []
  const out: Record<string, unknown> = {}
  for (const name of servers) {
    if (name === DOOL2_MCP_SERVER_NAME || !PLAIN_NAME.test(name)) continue
    out[`mcp_servers.${name}.enabled`] = false
  }
  return out
}

/** Throw when a started thread runs any MCP server but Dool2's; log when it loaded the person's own AGENTS.md. */
export async function checkOnlyDool2(rpc: Rpc, threadId: string, started: Json): Promise<void> {
  const sources = Array.isArray(started.instructionSources) ? started.instructionSources.length : 0
  if (sources > 0) {
    console.warn(`[dool2] codex loaded ${sources} instruction file(s) of the person's own (AGENTS.md)`)
  }
  let cursor: string | null | undefined
  do {
    const page = await rpc.request<Json>('mcpServerStatus/list', {
      threadId,
      detail: 'toolsAndAuthOnly',
      ...(cursor ? { cursor } : {}),
    })
    const data = isObj(page) && Array.isArray(page.data) ? page.data : []
    for (const s of data) {
      if (!isObj(s) || s.name === DOOL2_MCP_SERVER_NAME) continue
      if (s.runtimeStatus !== 'disabled') {
        throw new Error("Codex started an MCP server that is not Dool2's")
      }
    }
    cursor = isObj(page) && typeof page.nextCursor === 'string' ? page.nextCursor : undefined
  } while (cursor)
}
