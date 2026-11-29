import { type AskCard, askItemsFrom, cleanAnswers, formatAnswers, type TurnEvent } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn } from './engine.js'
import { InMemoryMemoryStore } from './memory.js'
import { RunController } from './run-controller.js'
import { scriptedBrain } from './scripted-brain.js'

const end = (stop: 'tool' | 'done'): TurnEvent => ({ kind: 'turn_end', stop })
const call = (id: string, name: 'ask' | 'approve' | 'memory', args: unknown): TurnEvent => ({
  kind: 'tool_call',
  call: { id, name, args },
})

describe('ask cards: shape', () => {
  it('reads one question, a batch, and an approve draft', () => {
    expect(askItemsFrom('ask', { question: 'Which date?', options: ['Dec 20', 'Dec 21'] })).toEqual([
      { id: 'q1', kind: 'question', text: 'Which date?', options: ['Dec 20', 'Dec 21'] },
    ])
    const batch = askItemsFrom('ask', {
      questions: [
        { kind: 'scope', text: 'Read your card statements?', scope: 'bank.example.com, read-only' },
        { kind: 'confirm', text: 'Send this?', draft: { kind: 'message', to: 'Mina', body: 'See you at 7' } },
        { text: 'Window or aisle?', options: ['Window', 'Aisle'] },
      ],
    })
    expect(batch.map((i) => i.kind)).toEqual(['scope', 'confirm', 'question'])
    expect(batch[1]?.draft).toEqual({ kind: 'message', to: 'Mina', body: 'See you at 7' })
    expect(
      askItemsFrom('approve', { label: 'Pay 59,800 KRW', draft: { kind: 'payment', amountKrw: 59800 } })[0],
    ).toMatchObject({
      kind: 'confirm',
      draft: { kind: 'payment', amountKrw: 59800 },
    })
  })

  it('keeps only answers that fit and words them for the brain', () => {
    const card: AskCard = {
      id: 'c',
      createdAt: 0,
      items: askItemsFrom('ask', {
        questions: [
          { kind: 'scope', text: 'Read statements?' },
          { text: 'Seat?', options: ['Window', 'Aisle'], allowOther: false },
        ],
      }),
    }
    const clean = cleanAnswers(card, [
      { itemId: 'q1', yes: true },
      { itemId: 'q2', choice: 'Roof' },
    ])
    expect(clean).toEqual([{ itemId: 'q1', yes: true }])
    expect(formatAnswers(card, clean)).toContain('Read statements? → allowed')
    expect(formatAnswers(card, clean)).toContain('Seat? → no answer')
  })
})

describe('ask cards in a turn', () => {
  it('waits for the answer and resumes the same turn with it', async () => {
    const cards: AskCard[] = []
    const store = new InMemoryMemoryStore()
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            call('a1', 'ask', {
              questions: [
                { text: 'Which date?', options: ['Dec 20', 'Dec 21'] },
                { kind: 'confirm', text: 'Book it?', draft: { kind: 'payment', amountKrw: 120000 } },
              ],
              reason: 'needs_person',
            }),
            end('tool'),
          ],
          [
            call('m1', 'memory', {
              op: 'save',
              kind: 'pref',
              what: 'Hotels',
              value: 'quiet room high floor',
            }),
            end('tool'),
          ],
          [{ kind: 'text', text: 'Booked for Dec 21.' }, end('done')],
        ]),
        bridges: makeFakeBridges(),
        memory: { store },
        asker: async (card) => {
          cards.push(card)
          return [
            { itemId: 'q1', choice: 'Dec 21' },
            { itemId: 'q2', yes: true, text: 'quiet room high floor please' },
          ]
        },
      },
      { message: 'book the hotel' },
    )
    expect(result.stop).toBe('done')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.items).toHaveLength(2)
    const results = result.transcript.flatMap((t) => (t.kind === 'tool_result' ? [t.result.content] : []))
    expect(results[0]).toContain('Which date? → Dec 21')
    expect(results[0]).toContain('Book it? → go ahead')
    // The answer is the person's words, so a pref quoting it passes the provenance check.
    expect(store.list().map((e) => e.what)).toEqual(['Hotels'])
    expect(result.transcript.map((t) => t.kind)).toEqual(expect.arrayContaining(['ask', 'answer']))
  })

  it('a closed card or a stopped turn says so', async () => {
    const closed = await runTurn(
      {
        brain: scriptedBrain([[call('a', 'approve', { label: 'Send it' }), end('tool')], [end('done')]]),
        bridges: makeFakeBridges(),
        asker: async () => undefined,
      },
      { message: 'send' },
    )
    const r = closed.transcript.find((t) => t.kind === 'tool_result')
    expect(r?.kind === 'tool_result' && r.result.content).toContain('has not answered')

    const controller = new RunController()
    const stopped = runTurn(
      {
        brain: scriptedBrain([
          [call('a', 'ask', { question: 'x?', reason: 'needs_person' }), end('tool')],
          [end('done')],
        ]),
        bridges: makeFakeBridges(),
        asker: (_card, signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve(undefined), { once: true }),
          ),
      },
      { message: 'go', controller },
    )
    await new Promise((r) => setTimeout(r, 10))
    controller.abort()
    expect((await stopped).stop).toBe('aborted')
  })

  it('without an asker the question is noted for the next message', async () => {
    const result = await runTurn(
      {
        brain: scriptedBrain([[call('a', 'ask', { question: 'Which?' }), end('tool')], [end('done')]]),
        bridges: makeFakeBridges(),
      },
      { message: 'x' },
    )
    const r = result.transcript.find((t) => t.kind === 'tool_result')
    expect(r?.kind === 'tool_result' && r.result.content).toContain('next message')
  })
})
