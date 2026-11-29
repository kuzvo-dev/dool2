#!/usr/bin/env node
// The command a subscription CLI launches as its stdio MCP server. It does one thing: connect to the daemon's socket
// (its endpoint is argv[2]), present the per-turn token (read from the 0600 file whose path is argv[3]), and pump bytes
// between this process's stdio and that socket, so the CLI talks MCP to the daemon's real tool server. No logic and no
// secret on the command line — just a pipe. See socket.ts for the daemon side.

import { readMcpToken, runStdioBridge } from './socket.js'

const endpoint = process.argv[2]
const tokenFile = process.argv[3]
if (!endpoint || !tokenFile) {
  process.stderr.write('dool2-mcp-stdio-bridge: usage: stdio-bridge <socket endpoint> <token file>\n')
  process.exit(2)
}

let token: string
try {
  token = readMcpToken(tokenFile)
} catch {
  process.stderr.write('dool2-mcp-stdio-bridge: cannot read the token file\n')
  process.exit(2)
}

runStdioBridge(endpoint, token).then(
  () => process.exit(0),
  (err: unknown) => {
    process.stderr.write(`dool2-mcp-stdio-bridge: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  },
)
