// The resident session, replayed from lines captured on the installed CLI (fixtures/stream-*.jsonl).
import { type McpBinding, type McpConnector, SessionMcp } from '@dool2/brain-cli-util'
import type { ToolHandler, TurnEvent } from '@dool2/core'
import { describe, expect, it, vi } from 'vitest'
import { ClaudeSession } from './session.js'
import { afterEachInput, fakeSpawn, fixture, inOrder, type Reply, turns } from './testing/fake-stream.js'

const text = (evs: TurnEvent[]) =>
  evs
    .filter((e) => e.kind === 'text')
    .map((e) => (e as { text: string }).text)
    .join('')
const metrics = (evs: TurnEvent[]) => evs.flatMap((e) => (e.kind === 'metric' ? [e.metric] : []))
const ends = (evs: TurnEvent[]) => evs.filter((e) => e.kind === 'turn_end')

async function collect(it: AsyncIterable<TurnEvent>, onEvent?: (e: TurnEvent) => void): Promise<TurnEvent[]> {
  const out: TurnEvent[] = []
  for await (const e of it) {
    out.push(e)
    onEvent?.(e)
  }
  return out
}

function session(reply: (index: number) => Reply, extra: { mcp?: SessionMcp; idleMs?: number } = {}) {
  const { spawn, procs } = fakeSpawn(reply)
  const s = new ClaudeSession({
    bin: '/usr/local/bin/claude',
    cwd: '/tmp/dool2/workspace',
    spawn,
    args: (binding, resumeId) => [
      '-p',
      ...(resumeId ? ['--resume', resumeId] : []),
      ...(binding ? ['--mcp-config', binding.args.join(' ')] : []),
    ],
    interruptGraceMs: 200,
    ...extra,
  })
  return { s, procs }
}

describe('ClaudeSession', () => {
  it('keeps one program for several turns and the conversation goes on', async () => {
    const [t1, t2] = turns(fixture('stream-multi-turn.jsonl'))
    const { s, procs } = session(() => inOrder([t1 as string[], t2 as string[]]))
    const a = await collect(s.send({ text: 'Say OK' }))
    const b = await collect(s.send({ text: 'Say PELICAN' }))
    expect(text(a)).toBe('OK')
    expect(text(b)).toBe('PELICAN')
    expect(ends(a)).toEqual([{ kind: 'turn_end', stop: 'done' }])
    expect(ends(b)).toEqual([{ kind: 'turn_end', stop: 'done' }])
    expect(procs).toHaveLength(1)
    // The ready probe goes first, then one user line per message.
    expect(procs[0]?.controls).toEqual(['initialize'])
    expect(procs[0]?.userTexts).toEqual(['Say OK', 'Say PELICAN'])
    expect(s.sessionId).toBe('5c3554ad-c193-41e2-894f-b465de8f98e7')
    await s.close()
    expect(procs[0]?.ended).toBe(true)
  })

  it('reports ready once per program and first-token latency per message (warm on a running program)', async () => {
    const [t1, t2] = turns(fixture('stream-multi-turn.jsonl'))
    const { s } = session(() => inOrder([t1 as string[], t2 as string[]]))
    const a = metrics(await collect(s.send({ text: 'Say OK' })))
    const b = metrics(await collect(s.send({ text: 'Say PELICAN' })))
    expect(a.map((m) => m.name)).toEqual(['ready', 'request', 'first_token'])
    expect(a.every((m) => m.mode === 'resident' && typeof m.ms === 'number')).toBe(true)
    // The second message went to a program that was already up: no ready, both latencies warm.
    expect(b.map((m) => [m.name, m.warm])).toEqual([
      ['request', true],
      ['first_token', true],
    ])
    await s.close()
  })

  it('writes a mid-turn message as a user line; the model reads it at its next step, in the same turn', async () => {
    // Captured: the message, then (after the tool call started) the steering line, which the CLI echoed after the
    // tool result and answered in the same turn with one result.
    const [afterMessage, afterSteer] = afterEachInput(fixture('stream-steer.jsonl'))
    const reply: Reply = (msg) => {
      if (msg.type !== 'user') return undefined
      const t = (msg.message as { content: string }).content
      return t.startsWith('Also') ? afterSteer : afterMessage
    }
    const { s, procs } = session(() => reply)
    let steered: boolean | undefined
    const evs = await collect(
      s.send({ text: 'Call the wait tool once, then reply in one short sentence.' }),
      (e) => {
        if (e.kind === 'tool_call' && steered === undefined)
          steered = s.steer('Also: end your answer with the word PELICAN.')
      },
    )
    expect(steered).toBe(true)
    expect(procs[0]?.userTexts).toEqual([
      'Call the wait tool once, then reply in one short sentence.',
      'Also: end your answer with the word PELICAN.',
    ])
    expect(text(evs)).toContain('PELICAN')
    expect(evs.filter((e) => e.kind === 'tool_call')).toHaveLength(1)
    expect(ends(evs)).toEqual([{ kind: 'turn_end', stop: 'done' }])
    // No turn runs now: a message has to wait for the caller's own path.
    expect(s.steer('late')).toBe(false)
    await s.close()
  })

  it('reads on to the next result when the CLI took a mid-turn line only after the turn ended', async () => {
    const r = (sub: string, result: string, sid = 's1') =>
      JSON.stringify({ type: 'result', subtype: sub, result, session_id: sid, is_error: false })
    const delta = (t: string) =>
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } },
      })
    const echo = (t: string) =>
      JSON.stringify({ type: 'user', isReplay: true, uuid: 'x', message: { role: 'user', content: t } })
    let n = 0
    const reply: Reply = (msg) => {
      if (msg.type !== 'user') return undefined
      n++
      // The first message's turn starts; the steer arrives, the first turn ends without taking it, then a second turn
      // takes it (its echo comes after the first result) and ends with its own result.
      if (n === 1) return [echo('first'), delta('Done. ')]
      return [r('success', 'Done.'), echo('second'), delta('And PELICAN.'), r('success', 'And PELICAN.')]
    }
    const { s } = session(() => reply)
    let once = false
    const evs = await collect(s.send({ text: 'first' }), (e) => {
      if (e.kind === 'text' && !once) {
        once = true
        s.steer('second')
      }
    })
    expect(text(evs)).toBe('Done. And PELICAN.')
    expect(ends(evs)).toEqual([{ kind: 'turn_end', stop: 'done' }])
    await s.close()
  })

  it('stops a turn with an interrupt and the same program takes the next message', async () => {
    const [t1, t2] = turns(fixture('stream-interrupt.jsonl'))
    const stopAt = (t1 as string[]).findIndex((l) => l.includes('"control_response"'))
    const beforeStop = (t1 as string[]).slice(0, stopAt)
    const afterStop = (t1 as string[]).slice(stopAt)
    let users = 0
    const reply: Reply = (msg) => {
      if (msg.type === 'control_request') return afterStop
      if (msg.type !== 'user') return undefined
      return users++ === 0 ? beforeStop : (t2 as string[])
    }
    const { s, procs } = session(() => reply)
    const ctl = new AbortController()
    const a = await collect(s.send({ text: 'Write a long essay', signal: ctl.signal }), (e) => {
      if (e.kind === 'metric' && e.metric.name === 'first_token') ctl.abort()
    })
    expect(ends(a)).toEqual([{ kind: 'turn_end', stop: 'aborted' }])
    expect(procs[0]?.controls).toEqual(['initialize', 'interrupt'])
    const b = await collect(s.send({ text: 'Say READY' }))
    expect(text(b)).toBe('READY')
    expect(procs).toHaveLength(1)
    await s.close()
  })

  it('stops the turn and reads its last lines away when the reader leaves early', async () => {
    const [t1, t2] = turns(fixture('stream-interrupt.jsonl'))
    const stopAt = (t1 as string[]).findIndex((l) => l.includes('"control_response"'))
    let users = 0
    const reply: Reply = (msg) => {
      if (msg.type === 'control_request') return (t1 as string[]).slice(stopAt)
      if (msg.type !== 'user') return undefined
      return users++ === 0 ? (t1 as string[]).slice(0, stopAt) : (t2 as string[])
    }
    const { s, procs } = session(() => reply)
    for await (const e of s.send({ text: 'Write a long essay' })) if (e.kind === 'metric') break
    const b = await collect(s.send({ text: 'Say READY' }))
    expect(procs[0]?.controls).toEqual(['initialize', 'interrupt'])
    expect(text(b)).toBe('READY')
    expect(ends(b)).toEqual([{ kind: 'turn_end', stop: 'done' }])
    await s.close()
  })

  it('starts the program again with --resume after it crashed between turns', async () => {
    const [t1, t2] = turns(fixture('stream-multi-turn.jsonl'))
    const { s, procs } = session((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]))
    await collect(s.send({ text: 'Say OK' }))
    procs[0]?.die(1)
    await procs[0]?.exit
    const b = await collect(s.send({ text: 'Say PELICAN' }))
    expect(text(b)).toBe('PELICAN')
    expect(procs).toHaveLength(2)
    expect(procs[1]?.args).toEqual(['-p', '--resume', '5c3554ad-c193-41e2-894f-b465de8f98e7'])
    // A fresh program is not warm: it reports its ready time again.
    expect(metrics(b).map((m) => m.name)).toContain('ready')
    await s.close()
  })

  it('ends the turn as failed when the program dies mid-turn', async () => {
    const [t1] = turns(fixture('stream-multi-turn.jsonl'))
    const { s } = session(() => (msg, proc) => {
      if (msg.type !== 'user') return undefined
      queueMicrotask(() => proc.die(1))
      return (t1 as string[]).slice(0, 3)
    })
    const evs = await collect(s.send({ text: 'Say OK' }))
    expect(ends(evs)).toEqual([{ kind: 'turn_end', stop: 'error' }])
    await s.close()
  })

  it('ends the program after it sat idle; the next message continues the session in a new one', async () => {
    const [t1, t2] = turns(fixture('stream-multi-turn.jsonl'))
    const { s, procs } = session((i) => inOrder([i === 0 ? (t1 as string[]) : (t2 as string[])]), {
      idleMs: 20,
    })
    await collect(s.send({ text: 'Say OK' }))
    await vi.waitFor(() => expect(procs[0]?.ended).toBe(true))
    expect(s.alive).toBe(false)
    const b = await collect(s.send({ text: 'Say PELICAN' }))
    expect(text(b)).toBe('PELICAN')
    expect(procs[1]?.args).toContain('--resume')
    await s.close()
  })

  it('starts the program once more when it came up without the Dool2 tools (the tool server was late)', async () => {
    const [t1] = turns(fixture('stream-multi-turn.jsonl'))
    const mcp = new SessionMcp(async () => ({ command: 'node', args: ['bridge'], close() {} }))
    const { s, procs } = session(() => inOrder([t1 as string[]]), { mcp })
    const evs = await collect(s.send({ text: 'Say OK' }))
    expect(procs).toHaveLength(2)
    expect(procs[0]?.killed).toBe(true)
    // Only once: the second program answers even without the tools.
    expect(text(evs)).toBe('OK')
    await s.close()
  })

  it('ends the program when it lists a tool that is not a Dool2 tool', async () => {
    const init = JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: 's',
      tools: ['Bash', 'mcp__dool2__code'],
    })
    const { s, procs } = session(() => inOrder([[init]]))
    const evs = await collect(s.send({ text: 'hi' }))
    expect(ends(evs)).toEqual([{ kind: 'turn_end', stop: 'error' }])
    expect(procs[0]?.killed).toBe(true)
    await s.close()
  })

  it('opens a fresh tool server (new endpoint and token) for every program and routes calls to the running turn', async () => {
    const tools = turns(fixture('stream-tools.jsonl'))[0] as string[]
    const bindings: McpBinding[] = []
    const closed: number[] = []
    let served: ToolHandler | undefined
    const connector: McpConnector = async (h) => {
      served = h
      const n = bindings.length
      const b: McpBinding = {
        command: 'node',
        args: ['bridge', `sock-${n}`, `token-${n}`],
        close: () => void closed.push(n),
      }
      bindings.push(b)
      return b
    }
    const handler = vi.fn<ToolHandler>(async (call) => ({ id: call.id, content: 'echo: hi' }))
    const { s, procs } = session((i) => inOrder([i === 0 ? tools : tools]), {
      mcp: new SessionMcp(connector),
    })
    const evs = await collect(
      s.send({ text: 'Call echo', tools: handler }),
      (e) => void (e.kind === 'tool_call' && served?.({ id: 'c1', name: 'code', args: {} })),
    )
    expect(evs.find((e) => e.kind === 'tool_call')).toMatchObject({ serviced: true })
    expect(handler).toHaveBeenCalledTimes(1)
    // Between turns no handler is bound: a stray call is refused, not run.
    expect((await served?.({ id: 'c2', name: 'code', args: {} }))?.isError).toBe(true)
    procs[0]?.die(1)
    await procs[0]?.exit
    await collect(s.send({ text: 'Call echo', tools: handler }))
    expect(bindings.map((b) => b.args[2])).toEqual(['token-0', 'token-1'])
    expect(procs[1]?.args.join(' ')).toContain('token-1')
    expect(closed).toContain(0)
    await s.close()
    expect(closed).toContain(1)
  })
})
