// The lockdown (ADR 0078): Dool2's model catalog, the person's MCP servers off per thread, the flags.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CliProcess, McpConnector, SpawnCli } from '@dool2/brain-cli-util'
import type { RunHandle, TurnEvent } from '@dool2/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCodexAppServerArgs, buildCodexArgs } from './args.js'
import { createCodexBrain } from './brain.js'
import { onlyDool2Catalog, writeOnlyDool2Catalog } from './catalog.js'
import { checkOnlyDool2, foreignMcpOff } from './isolation.js'
import { fakeAppServer } from './testing/fake-app-server.js'

type Json = Record<string, unknown>
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'dool2-catalog-test-'))
  dirs.push(d)
  return d
}

/** Two models as codex-cli 0.172.0 `debug models` prints them (fields trimmed to the ones Dool2 changes). */
const CATALOG = {
  models: [
    {
      slug: 'gpt-6.2-sol',
      tool_mode: 'code_mode_only',
      multi_agent_version: 'v2',
      multi_agent_reasoning_effort: 'low',
      apply_patch_tool_type: 'freeform',
      supports_search_tool: true,
      node_repl_disabled: false,
      shell_type: 'unified_exec',
    },
    { slug: 'gpt-6-luna', tool_mode: 'code_mode_only', multi_agent_version: 'v1' },
  ],
}

const printing =
  (out: string, code = 0): SpawnCli =>
  () =>
    ({
      lines: (async function* () {
        for (const l of out.split('\n')) if (l.trim()) yield l
      })(),
      exit: Promise.resolve({ code, stderrTail: code ? 'boom' : '' }),
      kill() {},
    }) as CliProcess

describe("Dool2's model catalog", () => {
  it('turns every model to plain tools: no JavaScript tool, sub-agents, tool search or patch tool', () => {
    const out = onlyDool2Catalog(CATALOG) as { models: Json[] }
    for (const m of out.models) {
      expect(m).toMatchObject({
        tool_mode: 'direct',
        supports_search_tool: false,
        node_repl_disabled: true,
        apply_patch_tool_type: null,
      })
      expect(m).not.toHaveProperty('multi_agent_version')
      expect(m).not.toHaveProperty('multi_agent_reasoning_effort')
    }
    expect(out.models[0]?.slug).toBe('gpt-6.2-sol')
  })

  it('refuses a catalog without models', () => {
    expect(() => onlyDool2Catalog({ models: [] })).toThrow()
    expect(() => onlyDool2Catalog('x')).toThrow()
  })

  it('writes the copy from `codex debug models`, and keeps an earlier copy when the program fails', async () => {
    const dir = tempDir()
    const path = await writeOnlyDool2Catalog('/bin/codex', printing(JSON.stringify(CATALOG, null, 2)), dir)
    expect(JSON.parse(readFileSync(path, 'utf8')).models[0].tool_mode).toBe('direct')
    expect(await writeOnlyDool2Catalog('/bin/codex', printing('', 1), dir)).toBe(path)
    await expect(writeOnlyDool2Catalog('/bin/codex', printing('', 1), tempDir())).rejects.toThrow()
  })

  it('does not start Codex without a catalog (fail closed)', async () => {
    const { spawn, procs } = fakeAppServer(() => [])
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: async () => '/bin/codex',
      mcpConnector: async () => ({ command: 'node', args: [], close() {} }),
      catalog: async () => {
        throw new Error('no catalog')
      },
    })
    const handle: RunHandle = {
      toolResult() {},
      steer() {},
      abort() {},
      tools: async (c) => ({ id: c.id, content: '' }),
    }
    const ev: TurnEvent[] = []
    for await (const e of brain.run({ system: 's', messages: [{ role: 'user', content: 'hi' }] }, handle))
      ev.push(e)
    expect(ev).toEqual([{ kind: 'turn_end', stop: 'error' }])
    expect(procs).toHaveLength(0)
  })
})

describe('flags', () => {
  it('the app-server and exec paths carry the same lockdown and isolation, and the catalog', () => {
    const app = buildCodexAppServerArgs({ catalogPath: '/c/cat.json' })
    const exec = buildCodexArgs({ system: '', messages: [] }, { catalogPath: '/c/cat.json' })
    for (const args of [app, exec]) {
      for (const flag of [
        'features.shell_tool=false',
        'features.unified_exec=false',
        'web_search="disabled"',
        'sandbox_mode="read-only"',
        'approval_policy="never"',
        'features.apps=false',
        'features.plugins=false',
        'features.hooks=false',
        'features.computer_use=false',
        'features.browser_use=false',
        'features.image_generation=false',
        'skills.include_instructions=false',
        'model_catalog_json="/c/cat.json"',
      ])
        expect(args).toContain(flag)
    }
    // exec skips the person's config.toml (the sign-in still comes from their CODEX_HOME) and saves nothing.
    expect(exec).toEqual(expect.arrayContaining(['--ignore-user-config', '--ephemeral']))
  })
})

describe("the person's own MCP servers", () => {
  it('turns off every server in the effective config but Dool2', async () => {
    const rpc = {
      request: vi.fn(async () => ({
        config: { mcp_servers: { dool2: {}, usersrv: {}, 'odd.name': {} } },
      })),
    }
    expect(await foreignMcpOff(rpc as never)).toEqual({ 'mcp_servers.usersrv.enabled': false })
  })

  it('ends the start when a server other than Dool2 still runs', async () => {
    const page = (data: Json[]) => ({ request: vi.fn(async () => ({ data, nextCursor: null })) })
    await expect(
      checkOnlyDool2(
        page([
          { name: 'dool2', runtimeStatus: 'connected' },
          { name: 'usersrv', runtimeStatus: 'disabled' },
        ]) as never,
        't',
        {},
      ),
    ).resolves.toBeUndefined()
    await expect(
      checkOnlyDool2(page([{ name: 'odd.name', runtimeStatus: 'starting' }]) as never, 't', {}),
    ).rejects.toThrow()
  })

  it('puts the off switches into thread/start', async () => {
    const { spawn, procs } = fakeAppServer(
      () => [],
      (method) => {
        if (method === 'config/read')
          return [{ id: '$id', result: { config: { mcp_servers: { dool2: {}, usersrv: {} } } } }]
        if (method === 'thread/start') return [{ id: '$id', result: { thread: { id: 'th1' } } }]
        return undefined
      },
    )
    const connector: McpConnector = async () => ({ command: 'node', args: [], close() {} })
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: async () => '/bin/codex',
      mcpConnector: connector,
      catalog: async () => '/c/cat.json',
    })
    await brain.prewarm?.({ system: 's' })
    expect(procs[0]?.request('thread/start')).toMatchObject({
      config: { 'mcp_servers.usersrv.enabled': false },
    })
    expect(procs[0]?.args).toContain('model_catalog_json="/c/cat.json"')
    await brain.close?.()
  })
})
