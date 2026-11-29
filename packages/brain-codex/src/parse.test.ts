import { readFileSync } from 'node:fs'
import type { TurnEvent } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { buildCodexArgs } from './args.js'
import { type CodexPolicyViolation, makeCodexParser } from './parse.js'

/** Feed a fixture through a fresh parser the way the bridge does: stop at the first turn_end, else call end(). */
function run(
  fixture: string,
  opts: { toolsViaMcp?: boolean } = {},
): { events: TurnEvent[]; violations: CodexPolicyViolation[] } {
  const violations: CodexPolicyViolation[] = []
  const parser = makeCodexParser({ ...opts, onPolicyViolation: (v) => violations.push(v) })
  const lines = readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
  const events: TurnEvent[] = []
  for (const l of lines) {
    const out = parser.push(JSON.parse(l))
    events.push(...out)
    if (out.some((e) => e.kind === 'turn_end')) return { events, violations }
  }
  events.push(...parser.end({ code: 0, stderrTail: '' }))
  return { events, violations }
}

const texts = (ev: TurnEvent[]) => ev.flatMap((e) => (e.kind === 'text' ? [e.text] : []))

describe('codex parser: current item.* shape', () => {
  it('maps reasoning, messages and a Dool2 MCP call (serviced, once) and ends done', () => {
    const { events, violations } = run('item-tool-call.jsonl', { toolsViaMcp: true })
    expect(violations).toEqual([])
    expect(events.filter((e) => e.kind === 'thinking')).toHaveLength(1)
    expect(texts(events)).toEqual(['Let me look at the page.', 'The page is titled Example.'])
    const calls = events.filter((e) => e.kind === 'tool_call')
    expect(calls).toEqual([
      {
        kind: 'tool_call',
        serviced: true,
        call: { id: 'item_2', name: 'code', args: { code: 'JSON.stringify(await page.snapshot())' } },
      },
    ])
    expect(events.at(-1)).toEqual({ kind: 'turn_end', stop: 'done' })
  })

  it('without MCP, a tool call ends the turn with stop tool', () => {
    const { events } = run('item-tool-call.jsonl')
    expect(events.at(-2)?.kind).toBe('tool_call')
    expect(events.at(-1)).toEqual({ kind: 'turn_end', stop: 'tool' })
  })

  it('turn.failed ends with error', () => {
    expect(run('item-turn-failed.jsonl').events.at(-1)).toEqual({ kind: 'turn_end', stop: 'error' })
  })

  it.each([
    ['item-command-execution.jsonl', { event: 'command_execution' }],
    ['item-file-change.jsonl', { event: 'file_change' }],
    ['item-foreign-mcp.jsonl', { event: 'mcp_tool_call', server: 'filesystem' }],
  ])('%s is a policy violation that aborts the turn before anything else is emitted', (fixture, v) => {
    const { events, violations } = run(fixture, { toolsViaMcp: true })
    expect(violations).toEqual([v])
    expect(events).toEqual([{ kind: 'turn_end', stop: 'error' }])
    // the command output that followed never reaches the transcript
    expect(JSON.stringify(events)).not.toContain('SECRET')
  })
})

describe('codex parser: older { id, msg } shape', () => {
  it('maps deltas and a Dool2 MCP call, skips the duplicate final message, ends done', () => {
    const { events, violations } = run('msg-tool-call.jsonl', { toolsViaMcp: true })
    expect(violations).toEqual([])
    expect(texts(events).join('')).toBe('Let me look. It is 2.')
    expect(events.filter((e) => e.kind === 'tool_call')).toHaveLength(1)
    expect(events.at(-1)).toEqual({ kind: 'turn_end', stop: 'done' })
  })

  it('exec_command_begin is a policy violation that aborts the turn', () => {
    const { events, violations } = run('msg-exec-command.jsonl', { toolsViaMcp: true })
    expect(violations).toEqual([{ event: 'exec_command_begin' }])
    expect(events).toEqual([{ kind: 'turn_end', stop: 'error' }])
  })

  it('ignores events after the turn ended', () => {
    const parser = makeCodexParser({ onPolicyViolation: () => {} })
    parser.push({ msg: { type: 'exec_command_begin' } })
    expect(parser.push({ msg: { type: 'agent_message_delta', delta: 'late' } })).toEqual([])
    expect(parser.end({ code: 0, stderrTail: '' })).toEqual([])
  })
})

describe('codex argv lockdown', () => {
  it('turns off the built-in shell, image, web and sub-agent hands and uses a read-only sandbox', () => {
    const argv = buildCodexArgs({ system: '', messages: [] }, {})
    const joined = argv.join(' ')
    expect(joined).not.toContain('danger')
    for (const kv of [
      'sandbox_mode="read-only"',
      'approval_policy="never"',
      'features.shell_tool=false',
      'features.unified_exec=false',
      'features.view_image=false',
      'features.multi_agent=false',
      'features.goals=false',
      'web_search="disabled"',
    ]) {
      expect(argv[argv.indexOf(kv) - 1]).toBe('-c')
    }
    expect(argv.slice(0, 3)).toEqual(['exec', '--json', '--skip-git-repo-check'])
    expect(argv.at(-1)).toBe('-')
  })
})

describe('codex MCP attach flags', () => {
  it('makes the Dool2 server required and lets its tools run without a Codex prompt', async () => {
    const { codexMcpArgs } = await import('@dool2/brain-cli-util')
    const argv = codexMcpArgs({ command: '/bin/node', args: ['bridge.js', '/tmp/s'], close() {} })
    expect(argv).toContain('mcp_servers.dool2.required=true')
    expect(argv).toContain('mcp_servers.dool2.default_tools_approval_mode="approve"')
    expect(argv).toContain('mcp_servers.dool2.command="/bin/node"')
  })
})
