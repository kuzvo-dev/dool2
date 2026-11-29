// A brain of its own for each sub-agent (ADR 0076): a separate program and tool server, a work fork that continues a
// copy of the parent's CLI session, torn down when the sub-agent ends.
import { readFileSync } from 'node:fs'
import type { McpConnector, WhichFn } from '@dool2/brain-cli-util'
import type { RunHandle, ToolHandler, TurnEvent, TurnInput } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { createClaudeBrain } from './brain.js'
import { fakeSpawn, fixture, inOrder, turns, withDool2Tools } from './testing/fake-stream.js'

const foundWhich: WhichFn = async () => '/usr/local/bin/claude'
const tools: ToolHandler = async (call) => ({ id: call.id, content: 'ok' })
const PARENT_SESSION = '5c3554ad-c193-41e2-894f-b465de8f98e7'

function counting() {
  let opened = 0
  let closed = 0
  const connector: McpConnector = async () => {
    opened++
    return {
      command: 'node',
      args: ['bridge', `sock${opened}`, `token${opened}`],
      close() {
        closed++
      },
    }
  }
  return { connector, stats: () => ({ opened, closed }) }
}

const handle = (): RunHandle => ({ toolResult() {}, steer() {}, abort() {}, tools })
async function collect(it: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const out: TurnEvent[] = []
  for await (const e of it) out.push(e)
  return out
}
const input = (...chat: ['user' | 'assistant', string][]): TurnInput => ({
  system: 'sys',
  messages: chat.map(([role, content]) => ({ role, content })),
})

describe('Claude sub-agent brains (ADR 0076)', () => {
  it('a work sub-agent forks the parent session and sends only its brief, on its own tool server', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const { connector, stats } = counting()
    const parent = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(parent.run(input(['user', 'Compare prices']), handle()))

    const sub = parent.subAgent?.({ kind: 'work' })
    expect(sub).toBeDefined()
    expect(sub).not.toBe(parent)
    await collect(
      sub?.run(
        input(['user', 'Compare prices'], ['assistant', 'On it'], ['user', 'Goal: check shop A']),
        handle(),
      ) ?? [],
    )
    expect(procs).toHaveLength(2)
    const args = procs[1]?.args ?? []
    expect(args[args.indexOf('--resume') + 1]).toBe(PARENT_SESSION)
    expect(args).toContain('--fork-session')
    expect(procs[1]?.userTexts).toEqual(['Goal: check shop A'])
    // Its own socket and token, not the parent's.
    expect(stats().opened).toBe(2)
    expect(args.join(' ')).toContain('sock2')

    await sub?.close?.()
    expect(procs[1]?.ended).toBe(true)
    expect(procs[0]?.ended).toBe(false)
    expect(stats().closed).toBe(1)
    await parent.close?.()
  })

  it('an explore sub-agent starts a fresh session (no resume), on the model the request asks for', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const { connector } = counting()
    const parent = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await collect(parent.run(input(['user', 'Compare prices']), handle()))
    const sub = parent.subAgent?.({ kind: 'explore' })
    await collect(sub?.run({ ...input(['user', 'Goal: read shop B']), model: 'haiku' }, handle()) ?? [])
    const args = procs[1]?.args ?? []
    expect(args).not.toContain('--resume')
    expect(args).not.toContain('--fork-session')
    expect(args[args.indexOf('--model') + 1]).toBe('haiku')
    await sub?.close?.()
    await parent.close?.()
  })

  it('a work sub-agent before the parent has a session starts fresh', async () => {
    const [t1] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[]]))
    const parent = createClaudeBrain({
      spawnStream: spawn,
      which: foundWhich,
      mcpConnector: counting().connector,
    })
    const sub = parent.subAgent?.({ kind: 'work' })
    await collect(sub?.run(input(['user', 'Goal: x']), handle()) ?? [])
    expect(procs[0]?.args).not.toContain('--fork-session')
    await sub?.close?.()
  })

  it('the CLI flag is real: a fork resumed the parent conversation under a new session id', () => {
    const lines = readFileSync(new URL('../fixtures/fork-session.jsonl', import.meta.url), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    const meta = lines[0] as { parent_session_id: string }
    const result = lines.find((l) => l.type === 'result') as {
      session_id: string
      result: string
      usage: { cache_read_input_tokens: number }
    }
    expect(result.session_id).not.toBe(meta.parent_session_id)
    expect(result.result).toContain('OK')
    expect(result.usage.cache_read_input_tokens).toBeGreaterThan(0)
  })
})
