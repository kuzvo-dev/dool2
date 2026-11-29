// The resident mode through createClaudeBrain: which messages go to the program, when it starts again, the fallback.
import type { CliProcess, McpConnector, SpawnCli, WhichFn } from '@dool2/brain-cli-util'
import type { RunHandle, ToolHandler, TurnEvent, TurnInput } from '@dool2/core'
import { describe, expect, it, vi } from 'vitest'
import { createClaudeBrain } from './brain.js'
import { unseenMessages } from './resident.js'
import { fakeSpawn, fixture, inOrder, turns, withDool2Tools } from './testing/fake-stream.js'

const foundWhich: WhichFn = async () => '/usr/local/bin/claude'
const tools: ToolHandler = async (call) => ({ id: call.id, content: 'ok' })
const connector: McpConnector = async () => ({
  command: 'node',
  args: ['bridge', 'sock', 'token'],
  close() {},
})

function handle(extra: Partial<RunHandle> = {}): RunHandle {
  return { toolResult() {}, steer() {}, abort() {}, tools, ...extra }
}

async function collect(it: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const out: TurnEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

const input = (system: string, ...chat: ['user' | 'assistant', string][]): TurnInput => ({
  system,
  messages: chat.map(([role, content]) => ({ role, content })),
})

describe('unseenMessages', () => {
  it('takes the user messages after the last one the program saw', () => {
    expect(unseenMessages(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c'])
    expect(unseenMessages(['a', 'b'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'd'])
  })
  it('matches at the end, so a capped history still continues', () => {
    expect(unseenMessages(['a', 'b', 'c', 'd'], ['c', 'd', 'e'])).toEqual(['e'])
  })
  it('continues when the history does not carry a message delivered mid-turn', () => {
    expect(unseenMessages(['a', 'b', 'steer'], ['a', 'b', 'c'])).toEqual(['c'])
  })
  it('is a new segment otherwise', () => {
    expect(unseenMessages([], ['a'])).toBeUndefined()
    expect(unseenMessages(['hi'], ['hi'])).toBeUndefined()
    expect(unseenMessages(['a', 'x'], ['b', 'y'])).toBeUndefined()
  })
})

describe('createClaudeBrain resident mode', () => {
  it('starts one program, sends only the new message, and keeps the stdin open', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[], t2 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(brain.run(input('sys', ['user', 'Say OK']), handle()))
    await collect(
      brain.run(input('sys', ['user', 'Say OK'], ['assistant', 'OK'], ['user', 'Say PELICAN']), handle()),
    )
    expect(procs).toHaveLength(1)
    expect(procs[0]?.userTexts).toEqual(['Say OK', 'Say PELICAN'])
    const args = procs[0]?.args ?? []
    expect(args).toContain('--replay-user-messages')
    // The same safety flags as a per-round turn: no built-in tools, only the Dool2 tool server.
    expect(args).toContain('--strict-mcp-config')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toContain('--append-system-prompt')
    await brain.close?.()
    expect(procs[0]?.ended).toBe(true)
  })

  it('keeps one program when site notes ride after the messages (ADR 0059)', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[], t2 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(brain.run(input('sys', ['user', 'Say OK'], ['user', '[Site notes] A']), handle()))
    await collect(
      brain.run(
        input(
          'sys',
          ['user', 'Say OK'],
          ['user', '[Site notes] A'],
          ['assistant', 'OK'],
          ['user', 'Say PELICAN'],
          ['user', '[Site notes] B'],
        ),
        handle(),
      ),
    )
    expect(procs).toHaveLength(1)
    expect(procs[0]?.userTexts.at(-1)).toBe('Say PELICAN\n\n[Site notes] B')
    await brain.close?.()
  })

  it('keeps one program when the memory block rides as its own entry before the message (ADR 0061)', async () => {
    // A block glued to the message would not match the plain history next turn: a fresh program every message.
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[], t2 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(
      brain.run(input('sys', ['user', '<dool2-memory>A</dool2-memory>'], ['user', 'Say OK']), handle()),
    )
    await collect(
      brain.run(
        input(
          'sys',
          ['user', 'Say OK'],
          ['assistant', 'OK'],
          ['user', '<dool2-memory>B</dool2-memory>'],
          ['user', 'Say PELICAN'],
        ),
        handle(),
      ),
    )
    expect(procs).toHaveLength(1)
    expect(procs[0]?.userTexts.at(-1)).toBe('<dool2-memory>B</dool2-memory>\n\nSay PELICAN')
    await brain.close?.()
  })

  it('a block glued to the message is a new segment (why the engine keeps it apart)', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(brain.run(input('sys', ['user', '<dool2-memory>A</dool2-memory>\n\nSay OK']), handle()))
    await collect(
      brain.run(
        input(
          'sys',
          ['user', 'Say OK'],
          ['assistant', 'OK'],
          ['user', '<dool2-memory>B</dool2-memory>\n\nSay PELICAN'],
        ),
        handle(),
      ),
    )
    expect(procs).toHaveLength(2)
    await brain.close?.()
  })

  it('starts again with --resume when the system prompt changes within the conversation', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(brain.run(input('sys A', ['user', 'Say OK']), handle()))
    await collect(
      brain.run(input('sys B', ['user', 'Say OK'], ['assistant', 'OK'], ['user', 'Say PELICAN']), handle()),
    )
    expect(procs).toHaveLength(2)
    expect(procs[0]?.ended).toBe(true)
    expect(procs[1]?.args).toContain('--resume')
    expect(procs[1]?.args[procs[1].args.indexOf('--append-system-prompt') + 1]).toBe('sys B')
    expect(procs[1]?.userTexts).toEqual(['Say PELICAN'])
    await brain.close?.()
  })

  it('starts a fresh program with the whole transcript for a new segment', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(brain.run(input('sys', ['user', 'Say OK']), handle()))
    await collect(
      brain.run(
        input('sys', ['user', 'other chat'], ['assistant', 'yes'], ['user', 'Say PELICAN']),
        handle(),
      ),
    )
    expect(procs).toHaveLength(2)
    expect(procs[1]?.args).not.toContain('--resume')
    expect(procs[1]?.userTexts).toEqual(['User: other chat\n\nAssistant: yes\n\nUser: Say PELICAN'])
    await brain.close?.()
  })

  it('takes steering from the turn loop while it runs and gives it back when the turn ends', async () => {
    const [t1] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn } = fakeSpawn(() => inOrder([t1 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    const takeSteering = vi.fn()
    await collect(brain.run(input('sys', ['user', 'Say OK']), handle({ takeSteering })))
    expect(typeof takeSteering.mock.calls[0]?.[0]).toBe('function')
    expect(takeSteering.mock.calls.at(-1)?.[0]).toBeUndefined()
    await brain.close?.()
  })

  it('runs per round with resident: false (the fallback) and without Dool2 tools', async () => {
    const calls: string[][] = []
    const spawn: SpawnCli = (_c, args) => {
      calls.push(args)
      async function* lines() {
        yield JSON.stringify({ type: 'system', subtype: 'init', tools: [] })
        yield JSON.stringify({ type: 'result', subtype: 'success', result: 'x' })
      }
      const p: CliProcess = { lines: lines(), exit: Promise.resolve({ code: 0, stderrTail: '' }), kill() {} }
      return p
    }
    const stream = fakeSpawn(() => inOrder([]))
    const off = createClaudeBrain({
      resident: false,
      spawn,
      spawnStream: stream.spawn,
      which: foundWhich,
      mcpConnector: connector,
    })
    const evs = await collect(off.run(input('sys', ['user', 'hi']), handle()))
    expect(calls).toHaveLength(1)
    expect(stream.procs).toHaveLength(0)
    // The per-round mode measures too, from the spawn.
    expect(
      evs
        .filter((e) => e.kind === 'metric')
        .map((e) => (e as { metric: { name: string; mode: string } }).metric),
    ).toEqual([{ name: 'ready', mode: 'per_round', ms: expect.any(Number) }])

    const on = createClaudeBrain({
      spawn,
      spawnStream: stream.spawn,
      which: foundWhich,
      mcpConnector: connector,
    })
    await collect(on.run(input('sys', ['user', 'hi']), { toolResult() {}, steer() {}, abort() {} }))
    expect(calls).toHaveLength(2)
    expect(stream.procs).toHaveLength(0)
  })
})
