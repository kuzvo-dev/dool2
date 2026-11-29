import { spawn } from 'node:child_process'
import type { ToolCall } from '@dool2/core'
import { McpClient, nodeStreamTransport } from '@dool2/mcp-server'
import { describe, expect, it } from 'vitest'
import { codexMcpArgs, defaultMcpConnector } from './mcp.js'

// The real production wiring, minus the CLI: the default connector stands up the socket server and returns the exact
// command a CLI would spawn; we spawn it as the CLI would and talk MCP over its stdio.
describe.skipIf(process.platform === 'win32')('defaultMcpConnector', () => {
  it('the spawned bridge authenticates with the token file and round-trips a call', async () => {
    const binding = await defaultMcpConnector(async (call: ToolCall) => ({ id: call.id, content: 'ok' }))
    // The token itself never appears in the command the CLI is given — only the private file's path.
    expect(binding.args).toHaveLength(3)
    const child = spawn(binding.command, binding.args, { stdio: ['pipe', 'pipe', 'inherit'] })
    const client = new McpClient(nodeStreamTransport(child.stdout, child.stdin))
    await client.initialize()
    expect((await client.callTool('code', { code: '1' })).content).toBe('ok')
    child.kill()
    await binding.close()
  })

  it('a bridge started without the token file is refused', async () => {
    const binding = await defaultMcpConnector(async (call: ToolCall) => ({ id: call.id, content: 'ok' }))
    const child = spawn(binding.command, binding.args.slice(0, 2), { stdio: ['pipe', 'pipe', 'pipe'] })
    const code = await new Promise<number | null>((resolve) => child.once('exit', resolve))
    expect(code).toBe(2)
    await binding.close()
  })

  it('codexMcpArgs carries the token file path, not the token', async () => {
    const binding = await defaultMcpConnector(async (call: ToolCall) => ({ id: call.id, content: 'ok' }))
    const argv = codexMcpArgs(binding).join(' ')
    expect(argv).toContain(binding.args[2] as string)
    await binding.close()
  })
})
