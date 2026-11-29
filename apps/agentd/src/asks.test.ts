// Cards to the person (ADR 0063) on the daemon side: the turn waits on an open card, an answer over HTTP resumes it,
// answers that do not fit are refused, and a card closes when the turn stops or times out.

import type { TurnEvent } from '@dool2/core'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { Agentd, type AgentdEvent } from './agentd.js'
import { type RunningHttpServer, startHttpServer } from './http.js'

const TOKEN = 'asks-token'
let running: RunningHttpServer | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

const askRounds = (): TurnEvent[][] => [
  [
    {
      kind: 'tool_call',
      call: {
        id: 'a1',
        name: 'ask',
        args: {
          reason: 'needs_person',
          questions: [
            { kind: 'scope', text: 'Read your card statements?', scope: 'bank.example.com, read-only' },
            { text: 'Which month?', options: ['October', 'November'], allowOther: false },
          ],
        },
      },
    },
    { kind: 'turn_end', stop: 'tool' },
  ],
  [{ kind: 'turn_end', stop: 'done' }],
]

async function waitFor<T>(f: () => T | undefined): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = f()
    if (v !== undefined) return v
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('timed out')
}

describe('cards to the person', () => {
  it('a turn waits on the card and an HTTP answer resumes it', async () => {
    const agentd = new Agentd({ brain: scriptedBrain(askRounds()), bridges: makeFakeBridges() })
    running = await startHttpServer({ agentd, token: TOKEN })
    const events: AgentdEvent[] = []
    const turn = agentd.send('how much did I spend?', { onEvent: (e) => events.push(e) })
    const card = await waitFor(() => agentd.asks()[0])
    expect(events.some((e) => e.type === 'ask')).toBe(true)
    const post = (body: unknown) =>
      fetch(`${running?.url}/answer`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const listed = (await (
      await fetch(`${running.url}/asks`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).json()) as { asks: { id: string }[] }
    expect(listed.asks.map((a) => a.id)).toEqual([card.id])
    // An answer outside the options is not an answer; the card stays open.
    expect((await post({ id: card.id, answers: [{ itemId: 'q2', choice: 'May' }] })).status).toBe(400)
    expect((await post({ id: 'nope', answers: [] })).status).toBe(404)
    const ok = await post({
      id: card.id,
      answers: [
        { itemId: 'q1', yes: true },
        { itemId: 'q2', choice: 'November' },
      ],
    })
    expect(ok.status).toBe(200)
    const result = await turn
    const tr = result.transcript.find((t) => t.kind === 'tool_result')
    expect(tr?.kind === 'tool_result' && tr.result.content).toContain('Read your card statements? → allowed')
    expect(events.some((e) => e.type === 'answer')).toBe(true)
    expect(agentd.asks()).toHaveLength(0)
  })

  it('closes the card when it times out or the turn stops', async () => {
    const timed = new Agentd({
      brain: scriptedBrain(askRounds()),
      bridges: makeFakeBridges(),
      askTimeoutMs: 20,
    })
    const r = await timed.send('x')
    const tr = r.transcript.find((t) => t.kind === 'tool_result')
    expect(tr?.kind === 'tool_result' && tr.result.content).toContain('has not answered')

    const stopped = new Agentd({ brain: scriptedBrain(askRounds()), bridges: makeFakeBridges() })
    const turn = stopped.send('y')
    await waitFor(() => stopped.asks()[0])
    stopped.abort()
    expect((await turn).stop).toBe('aborted')
    expect(stopped.asks()).toHaveLength(0)
  })
})
