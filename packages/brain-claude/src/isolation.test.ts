import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildClaudeArgs, CLAUDE_ISOLATION_FLAGS } from './args.js'

const fixture = readFileSync(new URL('../fixtures/isolated-init.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as Record<string, unknown>)

describe("the person's own Claude Code setup stays out (ADR 0071)", () => {
  it('every turn loads no settings files and no skills or commands', () => {
    const args = buildClaudeArgs({ system: 'sys', messages: [] }, {})
    const i = args.indexOf('--setting-sources')
    expect(i).toBeGreaterThan(-1)
    expect(args[i + 1]).toBe('')
    expect(args).toContain('--disable-slash-commands')
    // --bare would turn the subscription sign-in off; it is never passed.
    expect(args).not.toContain('--bare')
    expect([...CLAUDE_ISOLATION_FLAGS]).toEqual(['--setting-sources', '', '--disable-slash-commands'])
  })

  it('a real run with these flags lists no user plugins, skills, commands or MCP servers, and no hook ran', () => {
    const init = fixture.find((e) => e.type === 'system' && e.subtype === 'init') as {
      plugins: { path: string }[]
      skills: unknown[]
      slash_commands: unknown[]
      mcp_servers: unknown[]
    }
    expect(init.plugins.every((p) => p.path === 'builtin')).toBe(true)
    expect(init.skills).toEqual([])
    expect(init.slash_commands).toEqual([])
    expect(init.mcp_servers).toEqual([])
    expect(fixture.some((e) => String(e.subtype ?? '').startsWith('hook'))).toBe(false)
    // Signed in with the CLI's own credentials (no API key), and the person's CLAUDE.md was not read.
    const result = fixture.find((e) => e.type === 'result') as { is_error: boolean; result: string }
    expect(result.is_error).toBe(false)
    expect(result.result).toBe('OK\nNO')
  })
})
