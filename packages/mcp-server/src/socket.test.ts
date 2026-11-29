import { existsSync, statSync } from 'node:fs'
import { connect as netConnect, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ToolCall } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { McpClient } from './client.js'
import { createMcpSocketServer, MCP_AUTH_PREFIX, readMcpToken, runStdioBridge } from './socket.js'
import { nodeStreamTransport } from './transport.js'

const handler = async (call: ToolCall) => ({ id: call.id, content: `socket ran ${call.name}` })

function open(endpoint: string): Promise<Socket> {
  const sock = netConnect(endpoint)
  return new Promise((resolve, reject) => {
    sock.once('connect', () => resolve(sock))
    sock.once('error', reject)
  })
}

/** Resolves true when the server hangs up on `sock` within `ms`. */
function dropped(sock: Socket, ms = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms)
    sock.once('close', () => {
      clearTimeout(t)
      resolve(true)
    })
    sock.on('error', () => {})
  })
}

// The production path end to end, minus the CLI: the daemon-side socket server runs the real MCP server over a socket,
// and a client connects over that same socket with the newline-JSON stream transport. Proves the real transport works
// without spawning any CLI. Unix-socket based; skipped on Windows named pipes to keep CI simple.
describe.skipIf(process.platform === 'win32')('createMcpSocketServer', () => {
  it('serves tool calls to a connection that presents the token first', async () => {
    const server = await createMcpSocketServer(handler)
    const sock = await open(server.endpoint)
    sock.write(`${MCP_AUTH_PREFIX}${server.token}\n`)

    const client = new McpClient(nodeStreamTransport(sock, sock))
    await client.initialize()
    const tools = await client.listTools()
    expect(tools.some((t) => t.name === 'code')).toBe(true)
    const res = await client.callTool('code', { code: '1+1' })
    expect(res.content).toBe('socket ran code')

    sock.destroy()
    await server.close()
  })

  it('accepts the auth line and the first MCP frame in one write', async () => {
    const server = await createMcpSocketServer(handler)
    const sock = await open(server.endpoint)
    const got = new Promise<string>((resolve) => sock.once('data', (d) => resolve(String(d))))
    sock.write(
      `${MCP_AUTH_PREFIX}${server.token}\n${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`,
    )
    expect(await got).toContain('"code"')
    sock.destroy()
    await server.close()
  })

  it('drops a connection with no token, a wrong token, or a raw MCP frame', async () => {
    const server = await createMcpSocketServer(handler)
    let calls = 0
    const counting = await createMcpSocketServer(async (c) => {
      calls++
      return handler(c)
    })
    for (const first of [
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'code', arguments: { code: '1' } } })}\n`,
      `${MCP_AUTH_PREFIX}${'0'.repeat(64)}\n`,
      `${MCP_AUTH_PREFIX}${counting.token.slice(0, -1)}\n`,
      'x'.repeat(400),
    ]) {
      const sock = await open(counting.endpoint)
      const gone = dropped(sock)
      sock.write(first)
      expect(await gone).toBe(true)
    }
    expect(calls).toBe(0)
    await counting.close()
    await server.close()
  })

  it('keeps the socket and token in a private per-turn folder and removes it on close', async () => {
    const server = await createMcpSocketServer(handler)
    const dir = dirname(server.endpoint)
    expect(dirname(server.tokenFile)).toBe(dir)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(server.tokenFile).mode & 0o777).toBe(0o600)
    expect(statSync(server.endpoint).mode & 0o077).toBe(0)
    expect(readMcpToken(server.tokenFile)).toBe(server.token)
    expect(server.token).toMatch(/^[0-9a-f]{64}$/)
    await server.close()
    expect(existsSync(dir)).toBe(false)
  })

  it('a fresh token per server', async () => {
    const a = await createMcpSocketServer(handler)
    const b = await createMcpSocketServer(handler)
    expect(a.token).not.toBe(b.token)
    await a.close()
    await b.close()
  })

  it('the stdio bridge sends the token and pumps MCP both ways', async () => {
    const server = await createMcpSocketServer(handler)
    const input = new PassThrough()
    const output = new PassThrough()
    const bridged = runStdioBridge(server.endpoint, readMcpToken(server.tokenFile), input, output)
    const client = new McpClient(nodeStreamTransport(output, input))
    await client.initialize()
    expect((await client.callTool('code', { code: '1' })).content).toBe('socket ran code')
    await server.close()
    await bridged
  })
})
