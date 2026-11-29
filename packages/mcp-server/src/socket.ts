// The production bridge between the daemon (where the tool handler and its sandbox + gate live) and a subscription CLI
// (which spawns its MCP servers as stdio child processes). The daemon cannot hand a CLI-spawned child an in-process
// closure, so: the daemon listens on a local socket here and runs the real MCP server over each connection; the CLI
// spawns the tiny stdio bridge (stdio-bridge.ts) which just pumps bytes between its own stdio and this socket. The
// handler never leaves the daemon, and no secret crosses the socket — only tool calls and their masked results.
//
// The socket is a unix domain socket (a Windows named pipe on win32): local-only, not a TCP port. Only Dool2's own
// bridge may talk to it:
//   - On unix the socket lives in a fresh per-turn folder only this user can enter (0700), and the socket itself is
//     0600, so another user's process cannot even connect.
//   - Every connection must first send `DOOL2-MCP-AUTH <token>\n`, where the token is 32 random bytes made for this
//     turn and compared in constant time. A connection that sends anything else, or nothing within a few seconds, is
//     dropped before it reaches the MCP server. On Windows (where a named pipe is open to other local accounts by
//     default) this token is the check.
//   - The token is never put on a command line (other processes can read those). It sits in a 0600 file inside the
//     private folder; the bridge gets the file's path as an argument and reads it.
// Tests exercise the server over a direct socket connection, so this real path is proven without any CLI.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type ServeMcpOptions, serveMcp, type ToolHandler } from './server.js'
import { nodeStreamTransport } from './transport.js'

/** The first line a connection must send: this prefix, the per-turn token, then a newline. */
export const MCP_AUTH_PREFIX = 'DOOL2-MCP-AUTH '

/** How long a new connection may take to authenticate before it is dropped. */
const AUTH_TIMEOUT_MS = 5_000
/** The auth line is short; anything longer without a newline is not our bridge. */
const AUTH_MAX_BYTES = 256

/** The absolute path to the compiled stdio-bridge script — the command a CLI launches as its stdio MCP server. */
export function stdioBridgePath(): string {
  return fileURLToPath(new URL('./stdio-bridge.js', import.meta.url))
}

/** A listening socket server. `endpoint` is what the stdio bridge connects to; `close()` stops it. */
export interface McpSocketServer {
  endpoint: string
  /** The per-turn secret a connection must present first. Kept in memory; never put on a command line. */
  token: string
  /** A 0600 file holding `token`, inside the private per-turn folder. Pass this path to the bridge. */
  tokenFile: string
  close(): Promise<void>
}

/** A fresh private folder (mkdtemp makes it 0700) and a unique endpoint: a named pipe on Windows, else a socket in it. */
function freshEndpoint(): { dir: string; endpoint: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dool2-mcp-'))
  try {
    chmodSync(dir, 0o700)
  } catch {}
  const id = `dool2-mcp-${process.pid}-${randomBytes(8).toString('hex')}`
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\${id}` : join(dir, 'mcp.sock')
  return { dir, endpoint }
}

/** Constant-time check of a presented token against the expected one. */
function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Wait for the auth line on a new connection. Resolves with any bytes that followed it (the start of the MCP stream),
 * or undefined when the connection must be dropped (wrong token, too long, timeout, closed).
 */
function awaitAuth(sock: Socket, token: string): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0)
    const done = (rest: Buffer | undefined): void => {
      clearTimeout(timer)
      // Stop the flow before dropping our listener, so no byte after the auth line is emitted to nobody.
      sock.pause()
      sock.removeListener('data', onData)
      sock.removeListener('close', onClose)
      resolve(rest)
    }
    const onClose = (): void => done(undefined)
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk])
      const nl = buf.indexOf(0x0a)
      if (nl < 0) {
        if (buf.length > AUTH_MAX_BYTES) done(undefined)
        return
      }
      const line = buf.subarray(0, nl).toString('utf8').replace(/\r$/, '')
      const ok = line.startsWith(MCP_AUTH_PREFIX) && tokenMatches(line.slice(MCP_AUTH_PREFIX.length), token)
      done(ok ? buf.subarray(nl + 1) : undefined)
    }
    const timer = setTimeout(() => done(undefined), AUTH_TIMEOUT_MS)
    sock.on('data', onData)
    sock.once('close', onClose)
  })
}

/**
 * Start a local socket server that runs the MCP tool server over each authenticated connection, all bound to one
 * `handler`. Returns once it is listening. One daemon turn opens one of these, points the CLI's MCP config at the
 * bridge with its `endpoint` and `tokenFile`, and closes it when the turn ends (which removes the private folder).
 */
export function createMcpSocketServer(
  handler: ToolHandler,
  opts: ServeMcpOptions = {},
): Promise<McpSocketServer> {
  const { dir, endpoint } = freshEndpoint()
  const token = randomBytes(32).toString('hex')
  const tokenFile = join(dir, 'token')
  writeFileSync(tokenFile, token, { mode: 0o600 })
  const sockets = new Set<Socket>()
  const server: Server = createServer((sock: Socket) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    sock.on('error', () => sockets.delete(sock))
    void awaitAuth(sock, token).then((rest) => {
      if (!rest) {
        sock.destroy()
        return
      }
      if (rest.length) sock.unshift(rest)
      serveMcp(nodeStreamTransport(sock, sock), handler, opts)
      // The transport's 'data' listener does not restart a stream that was explicitly paused.
      sock.resume()
    })
  })
  const cleanup = (): void => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }

  return new Promise<McpSocketServer>((resolve, reject) => {
    server.once('error', (err) => {
      cleanup()
      reject(err)
    })
    server.listen(endpoint, () => {
      server.removeAllListeners('error')
      if (process.platform !== 'win32') {
        try {
          chmodSync(endpoint, 0o600)
        } catch {}
      }
      resolve({
        endpoint,
        token,
        tokenFile,
        close(): Promise<void> {
          for (const sock of sockets) sock.destroy()
          sockets.clear()
          return new Promise<void>((res) =>
            server.close(() => {
              cleanup()
              res()
            }),
          )
        },
      })
    })
  })
}

/** Read the per-turn token from the 0600 file the daemon wrote. */
export function readMcpToken(tokenFile: string): string {
  return readFileSync(tokenFile, 'utf8').trim()
}

/**
 * The stdio-side byte pump: connect to `endpoint`, send the auth line, and shuttle bytes both ways between the CLI (this process's stdio)
 * and the daemon's socket. No JSON parsing here — framing is the transport's job at both real ends. Resolves when the
 * connection ends. This is what the CLI launches as its stdio MCP server command.
 */
export function runStdioBridge(
  endpoint: string,
  token: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const sock = connect(endpoint)
    sock.on('connect', () => {
      // The first frame proves this bridge was started by the daemon for this turn.
      sock.write(`${MCP_AUTH_PREFIX}${token}\n`)
      input.pipe(sock)
      sock.pipe(output)
    })
    sock.on('close', () => resolve())
    sock.on('error', (err: Error) => reject(err))
  })
}
