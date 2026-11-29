// Prewarm (ADR 0073): the resident program starts before the message, and the first message goes into it.
import type { McpConnector, WhichFn } from '@dool2/brain-cli-util'
import type { RunHandle, ToolHandler, TurnEvent, TurnInput } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { createClaudeBrain } from './brain.js'
import { fakeSpawn, fixture, inOrder, turns, withDool2Tools } from './testing/fake-stream.js'

const foundWhich: WhichFn = async () => '/usr/local/bin/claude'
const tools: ToolHandler = async (call) => ({ id: call.id, content: 'ok' })
const connector: McpConnector = async () => ({
  command: 'node',
  args: ['bridge', 'sock', 'token'],
  close() {},
})
const handle = (): RunHandle => ({ toolResult() {}, steer() {}, abort() {}, tools })
async function collect(it: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
  const out: TurnEvent[] = []
  for await (const e of it) out.push(e)
  return out
}
const input = (system: string, ...chat: ['user' | 'assistant', string][]): TurnInput => ({
  system,
  messages: chat.map(([role, content]) => ({ role, content })),
})

describe('prewarm (ADR 0073)', () => {
  it('starts the program before the first message, which then goes into it', async () => {
    const [t1] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await brain.prewarm?.({ system: 'sys' })
    expect(procs).toHaveLength(1)
    expect(procs[0]?.userTexts).toEqual([])
    await brain.prewarm?.({ system: 'sys' }) // already up: nothing more starts
    expect(procs).toHaveLength(1)
    await collect(brain.run(input('sys', ['user', 'Say OK']), handle()))
    expect(procs).toHaveLength(1)
    expect(procs[0]?.args).not.toContain('--resume')
    expect(procs[0]?.userTexts).toEqual(['Say OK'])
    await brain.close?.()
  })

  it('a first message with a whole history still uses the warm program', async () => {
    const [t1] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn(() => inOrder([t1 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await brain.prewarm?.({ system: 'sys' })
    await collect(
      brain.run(input('sys', ['user', 'hi'], ['assistant', 'hello'], ['user', 'Say OK']), handle()),
    )
    expect(procs).toHaveLength(1)
    expect(procs[0]?.userTexts).toEqual(['User: hi\n\nAssistant: hello\n\nUser: Say OK'])
    await brain.close?.()
  })

  it('a different system prompt starts again as usual', async () => {
    const [t1] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder(i === 0 ? [] : [t1 as string[]]))
    const brain = createClaudeBrain({ spawnStream: spawn, which: foundWhich, mcpConnector: connector })
    await brain.prewarm?.({ system: 'old' })
    await collect(brain.run(input('new', ['user', 'Say OK']), handle()))
    expect(procs).toHaveLength(2)
    expect(procs[0]?.ended || procs[0]?.killed).toBe(true)
    expect(procs[1]?.args[procs[1].args.indexOf('--append-system-prompt') + 1]).toBe('new')
    await brain.close?.()
  })

  it('after the program sat idle and ended, prewarm resumes the conversation it holds', async () => {
    const [t1, t2] = turns(withDool2Tools(fixture('stream-multi-turn.jsonl')))
    const { spawn, procs } = fakeSpawn((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    const brain = createClaudeBrain({
      spawnStream: spawn,
      which: foundWhich,
      mcpConnector: connector,
      idleMs: 5,
    })
    await collect(brain.run(input('sys', ['user', 'Say OK']), handle()))
    await new Promise((r) => setTimeout(r, 30))
    expect(procs[0]?.ended || procs[0]?.killed).toBe(true)
    await brain.prewarm?.({ system: 'sys' })
    expect(procs).toHaveLength(2)
    expect(procs[1]?.args).toContain('--resume')
    await collect(
      brain.run(input('sys', ['user', 'Say OK'], ['assistant', 'OK'], ['user', 'Say PELICAN']), handle()),
    )
    expect(procs).toHaveLength(2)
    expect(procs[1]?.userTexts).toEqual(['Say PELICAN'])
    await brain.close?.()
  })

  it('per round (resident off) there is nothing to start', async () => {
    const { spawn, procs } = fakeSpawn(() => inOrder([]))
    const brain = createClaudeBrain({
      spawnStream: spawn,
      which: foundWhich,
      mcpConnector: connector,
      resident: false,
    })
    await brain.prewarm?.({ system: 'sys' })
    expect(procs).toHaveLength(0)
  })
})
