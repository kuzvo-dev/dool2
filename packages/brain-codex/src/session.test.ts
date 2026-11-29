// The resident Codex brain against a replayed `codex app-server` (fixtures/app-server-*.jsonl). No real CLI runs.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { McpConnector, WhichFn } from '@dool2/brain-cli-util'
import type { RunHandle, ToolHandler, TurnEvent, TurnInput } from '@dool2/core'
import { describe, expect, it, vi } from 'vitest'
import { errorReason, usageOf } from './appmap.js'
import { createCodexBrain } from './brain.js'
import { type Extra, type FakeAppServer, fakeAppServer, recording } from './testing/fake-app-server.js'

type Json = Record<string, unknown>
const foundWhich: WhichFn = async () => '/usr/local/bin/codex'
const catalog = async () => '/tmp/dool2-test/model-catalog.json'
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

const text = (ev: TurnEvent[]) =>
  ev
    .filter((e) => e.kind === 'text')
    .map((e) => (e as { text: string }).text)
    .join('')

/** A scripted program: every thread call answers thread th<n>, every turn/start runs `turn(n, params)`. */
function scripted(turn: (n: number, params: Json, proc: FakeAppServer) => Json[] = defaultTurn): Extra {
  let threads = 0
  let turns = 0
  return (method, params, proc) => {
    if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
      threads++
      const id = method === 'thread/resume' ? String(params.threadId) : `th${threads}`
      return [{ id: '$id', result: { thread: { id }, model: 'gpt-6.2-sol', reasoningEffort: 'medium' } }]
    }
    if (method === 'turn/start') {
      turns++
      return [{ id: '$id', result: { turn: { id: `tu${turns}` } } }, ...turn(turns, params, proc)]
    }
    return undefined
  }
}

function defaultTurn(n: number, params: Json): Json[] {
  const t = String(params.threadId)
  return [
    {
      method: 'item/agentMessage/delta',
      params: { threadId: t, turnId: `tu${n}`, itemId: `m${n}`, delta: `ok ${n}` },
    },
    completed(t, `tu${n}`),
  ]
}

const completed = (threadId: string, id: string, status = 'completed') => ({
  method: 'turn/completed',
  params: { threadId, turn: { id, status, error: null, items: [] } },
})

describe('resident Codex on app-server (recorded against a stand-in model)', () => {
  it('runs a turn with a Dool2 tool call and reports usage and timings', async () => {
    const { spawn, procs } = fakeAppServer(() => recording('app-server-tool-call.jsonl'))
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    const ev = await collect(brain.run(input('DOOL2', ['user', 'hi']), handle()))

    const call = ev.find((e) => e.kind === 'tool_call')
    expect(call).toMatchObject({
      kind: 'tool_call',
      serviced: true,
      call: { name: 'code', args: { code: '1+1' } },
    })
    expect(text(ev)).toBe('Two.')
    expect(ev.filter((e) => e.kind === 'usage')).toEqual([
      // One per model request: the Dool2 call, the refused `exec`, the answer.
      { kind: 'usage', usage: { input: 60, output: 5, cacheRead: 40 } },
      { kind: 'usage', usage: { input: 60, output: 5, cacheRead: 40 } },
      { kind: 'usage', usage: { input: 60, output: 5, cacheRead: 40 } },
    ])
    expect(ev.some((e) => e.kind === 'metric' && e.metric.name === 'ready')).toBe(true)
    expect(ev.some((e) => e.kind === 'metric' && e.metric.name === 'first_token')).toBe(true)
    expect(ev.at(-1)).toEqual({ kind: 'turn_end', stop: 'done' })

    const p = procs[0] as FakeAppServer
    expect(p.methods.slice(0, 6)).toEqual([
      'initialize',
      'initialized',
      'config/read',
      'thread/start',
      'mcpServerStatus/list',
      'turn/start',
    ])
    expect(p.request('thread/start')).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'read-only',
      developerInstructions: 'DOOL2',
    })
    expect(p.request('turn/start')).toMatchObject({ input: [{ type: 'text', text: 'hi' }] })
    // The same lockdown as a per-round turn, plus Dool2's tool server.
    expect(p.args[0]).toBe('app-server')
    expect(p.args).toContain('features.shell_tool=false')
    expect(p.args).toContain('sandbox_mode="read-only"')
    expect(p.args).toContain('mcp_servers.dool2.required=true')
    await brain.close?.()
    expect(p.ended).toBe(true)
  })

  it('hands a mid-turn message to the running turn and stops a turn with turn/interrupt', async () => {
    const { spawn, procs } = fakeAppServer(() => recording('app-server-steer-interrupt.jsonl'))
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    const delivered: boolean[] = []
    const ev1 = await collect(
      brain.run(
        input('DOOL2', ['user', 'first']),
        handle({
          takeSteering: (deliver) => {
            if (deliver) setTimeout(() => delivered.push(deliver('STEERED')), 20)
          },
        }),
      ),
    )
    expect(delivered).toEqual([true])
    expect(text(ev1)).toBe('Saw the steer.')
    expect(ev1.at(-1)).toEqual({ kind: 'turn_end', stop: 'done' })
    const p = procs[0] as FakeAppServer
    const turnId = (JSON.parse(JSON.stringify(p.written)) as Json[]).find((w) => w.method === 'turn/steer')
    expect(turnId?.params).toMatchObject({ expectedTurnId: '01a226cf-c84f-7372-bfff-d36409be3934' })

    const stop = new AbortController()
    setTimeout(() => stop.abort(), 30)
    const ev2 = await collect(
      brain.run(
        input('DOOL2', ['user', 'first'], ['assistant', 'Saw the steer.'], ['user', 'second']),
        handle({ signal: stop.signal }),
      ),
    )
    expect(ev2.at(-1)).toEqual({ kind: 'turn_end', stop: 'aborted' })
    expect(procs).toHaveLength(1)
    expect(p.request('turn/start', 1)).toMatchObject({ input: [{ text: 'second' }] })
    expect(p.methods).toContain('turn/interrupt')
    await brain.close?.()
  })
})

describe('resident Codex segments', () => {
  it('sends a picture the person attached as an image item before the text (ADR 0084)', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(
      brain.run(
        {
          system: 'sys',
          messages: [{ role: 'user', content: 'what?', images: [{ mediaType: 'image/png', data: 'QUJD' }] }],
        },
        handle(),
      ),
    )
    expect(procs[0]?.request('turn/start')).toMatchObject({
      input: [
        { type: 'image', url: 'data:image/png;base64,QUJD' },
        { type: 'text', text: 'what?' },
      ],
    })
    await brain.close?.()
  })

  it('sends only the new message and keeps one program', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(brain.run(input('sys', ['user', 'A']), handle()))
    const ev = await collect(
      brain.run(input('sys', ['user', 'A'], ['assistant', 'ok 1'], ['user', 'B']), handle()),
    )
    expect(text(ev)).toBe('ok 2')
    expect(procs).toHaveLength(1)
    expect(procs[0]?.request('turn/start', 1)).toMatchObject({ input: [{ text: 'B' }] })
    await brain.close?.()
  })

  it('resumes the thread in a new program when the system prompt changes', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(brain.run(input('sys', ['user', 'A']), handle()))
    await collect(brain.run(input('sys2', ['user', 'A'], ['assistant', 'ok 1'], ['user', 'B']), handle()))
    expect(procs).toHaveLength(2)
    expect(procs[1]?.request('thread/resume')).toMatchObject({
      threadId: 'th1',
      developerInstructions: 'sys2',
    })
    expect(procs[1]?.request('turn/start')).toMatchObject({ input: [{ text: 'B' }] })
    await brain.close?.()
  })

  it('starts a fresh thread with the whole transcript for a new conversation', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(brain.run(input('sys', ['user', 'A']), handle()))
    await collect(brain.run(input('sys', ['user', 'X'], ['assistant', 'Y'], ['user', 'Z']), handle()))
    expect(procs).toHaveLength(2)
    expect(procs[1]?.methods).toContain('thread/start')
    expect(procs[1]?.request('turn/start')).toMatchObject({
      input: [{ text: 'User: X\n\nAssistant: Y\n\nUser: Z' }],
    })
    await brain.close?.()
  })

  it('runs a side job on its model and sets the thread model back on the next turn', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(brain.run({ ...input('sys', ['user', 'A']), model: 'gpt-6-luna', effort: 'low' }, handle()))
    await collect(brain.run(input('sys', ['user', 'A'], ['assistant', 'ok 1'], ['user', 'B']), handle()))
    expect(procs[0]?.request('turn/start', 0)).toMatchObject({ model: 'gpt-6-luna', effort: 'low' })
    expect(procs[0]?.request('turn/start', 1)).toMatchObject({ model: 'gpt-6.2-sol', effort: 'medium' })
    await brain.close?.()
  })

  it('runs per round (codex exec) when the turn has no Dool2 tools', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const calls: string[][] = []
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
      spawn: (_c, args) => {
        calls.push(args)
        return {
          lines: (async function* () {
            yield JSON.stringify({
              type: 'item.completed',
              item: { id: 'i', type: 'agent_message', text: 'hi' },
            })
            yield JSON.stringify({ type: 'turn.completed' })
          })(),
          exit: Promise.resolve({ code: 0, stderrTail: '' }),
          kill() {},
        }
      },
    })
    const ev = await collect(brain.run(input('sys', ['user', 'A']), handle({ tools: undefined })))
    expect(text(ev)).toBe('hi')
    expect(procs).toHaveLength(0)
    expect(calls[0]?.slice(0, 2)).toEqual(['exec', '--json'])
  })

  it('prewarms the program and thread, and the first message goes into it', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await brain.prewarm?.({ system: 'sys' })
    expect(procs[0]?.methods).toEqual([
      'initialize',
      'initialized',
      'config/read',
      'thread/start',
      'mcpServerStatus/list',
    ])
    const ev = await collect(brain.run(input('sys', ['user', 'A']), handle()))
    expect(text(ev)).toBe('ok 1')
    expect(procs).toHaveLength(1)
    expect(ev.find((e) => e.kind === 'metric' && e.metric.name === 'first_token')).toMatchObject({
      metric: { warm: true },
    })
    await brain.close?.()
  })

  it('gives a work sub-agent a forked copy of the thread and an explore a fresh one', async () => {
    const { spawn, procs } = fakeAppServer(() => [], scripted())
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    await collect(brain.run(input('sys', ['user', 'A']), handle()))
    const work = brain.subAgent?.({ kind: 'work' })
    const explore = brain.subAgent?.({ kind: 'explore' })
    await collect(
      (work as NonNullable<typeof work>).run(input('sys', ['user', 'A'], ['user', 'brief']), handle()),
    )
    await collect((explore as NonNullable<typeof explore>).run(input('sys', ['user', 'look']), handle()))
    expect(procs).toHaveLength(3)
    expect(procs[1]?.request('thread/fork')).toMatchObject({ threadId: 'th1' })
    expect(procs[1]?.request('turn/start')).toMatchObject({ input: [{ text: 'brief' }] })
    expect(procs[2]?.methods).toContain('thread/start')
    await Promise.all([brain.close?.(), work?.close?.(), explore?.close?.()])
  })

  it('runs a steer the program refused (the turn had just ended) as one more turn', async () => {
    // Turn 1 ends only when the steer arrives, and the steer is refused (it came too late).
    const extra = scripted((n, params) => (n === 1 ? [] : defaultTurn(n, params)))
    const { spawn, procs } = fakeAppServer(
      () => [],
      (method, params, proc) => {
        if (method === 'turn/steer') {
          return [
            { id: '$id', error: { code: -32600, message: 'no active turn to steer' } },
            {
              method: 'item/agentMessage/delta',
              params: { threadId: 'th1', turnId: 'tu1', itemId: 'm1', delta: 'ok 1' },
            },
            completed('th1', 'tu1'),
          ]
        }
        return extra(method, params, proc)
      },
    )
    const brain = createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
    })
    const ev = await collect(
      brain.run(
        input('sys', ['user', 'A']),
        handle({ takeSteering: (deliver) => void (deliver && setTimeout(() => deliver('late one'), 20)) }),
      ),
    )
    expect(text(ev)).toBe('ok 1\n\nok 2')
    expect(procs[0]?.request('turn/start', 1)).toMatchObject({ input: [{ text: 'late one' }] })
    expect(ev.filter((e) => e.kind === 'turn_end')).toHaveLength(1)
    await brain.close?.()
  })
})

const CASES = readFileSync(
  fileURLToPath(new URL('../fixtures/app-server-schema-cases.jsonl', import.meta.url)),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Json)
  .filter((l) => typeof l.case === 'string')
const caseNotes = (name: string) => CASES.filter((c) => c.case === name).map(({ case: _c, ...m }) => m)

/** A program whose first turn prints the notifications of one schema-derived case. */
function caseBrain(name: string, onPolicyViolation = vi.fn()) {
  const { spawn, procs } = fakeAppServer(
    () => [],
    scripted(() => caseNotes(name)),
  )
  return {
    brain: createCodexBrain({
      spawnStream: spawn,
      which: foundWhich,
      catalog,
      mcpConnector: connector,
      onPolicyViolation,
    }),
    procs,
    onPolicyViolation,
  }
}

describe('resident Codex policy (schema-derived cases)', () => {
  it.each([
    ['command-execution', 'commandExecution'],
    ['file-change', 'fileChange'],
    ['web-search', 'webSearch'],
    ['dynamic-tool', 'dynamicToolCall'],
    ['image-view', 'imageView'],
    ['hook-prompt', 'hookPrompt'],
    ['sub-agent', 'collabAgentToolCall'],
    ['foreign-mcp', 'mcpToolCall'],
    ['other-thread', 'otherThread'],
  ])('ends the turn and the program on %s', async (name, event) => {
    const { brain, procs, onPolicyViolation } = caseBrain(name)
    const ev = await collect(brain.run(input('sys', ['user', 'A']), handle()))
    expect(ev.at(-1)).toEqual({ kind: 'turn_end', stop: 'error' })
    expect(onPolicyViolation).toHaveBeenCalledWith(expect.objectContaining({ event }))
    expect(procs[0]?.killed).toBe(true)
    await brain.close?.()
  })

  it('tells a sign-in problem and an exhausted quota apart', async () => {
    const a = caseBrain('unauthorized')
    expect((await collect(a.brain.run(input('s', ['user', 'A']), handle()))).at(-1)).toEqual({
      kind: 'turn_end',
      stop: 'error',
      reason: 'auth',
    })
    const b = caseBrain('usage-limit')
    expect((await collect(b.brain.run(input('s', ['user', 'A']), handle()))).at(-1)).toEqual({
      kind: 'turn_end',
      stop: 'error',
      reason: 'quota',
    })
    await Promise.all([a.brain.close?.(), b.brain.close?.()])
  })

  it('maps reasoning, a reply without deltas and cache usage', async () => {
    const { brain } = caseBrain('reasoning-and-text')
    const ev = await collect(brain.run(input('s', ['user', 'A']), handle()))
    expect(ev.filter((e) => e.kind === 'thinking')).toEqual([{ kind: 'thinking', text: 'Thinking.' }])
    expect(text(ev)).toBe('Whole reply.')
    expect(ev.find((e) => e.kind === 'usage')).toEqual({
      kind: 'usage',
      usage: { input: 30, output: 20, cacheRead: 60, cacheWrite: 10 },
    })
    await brain.close?.()
  })
})

describe('error reasons and usage', () => {
  it('reads codexErrorInfo', () => {
    expect(errorReason('rateLimitExceeded')).toBe('rate_limit')
    expect(errorReason({ httpConnectionFailed: { httpStatusCode: null } })).toBe('network')
    expect(errorReason({ responseStreamDisconnected: { httpStatusCode: 401 } })).toBe('auth')
    expect(errorReason('serverOverloaded')).toBe('provider')
  })
  it('ignores an empty usage', () => {
    expect(usageOf({ inputTokens: 0, outputTokens: 0 })).toBeUndefined()
  })
})
