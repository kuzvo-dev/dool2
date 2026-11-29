import type { TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn, type TranscriptItem } from './engine.js'
import { makeContract, numbersIn, STUCK_LADDER, unsourcedNumbers } from './finish-check.js'
import { scriptedBrain } from './scripted-brain.js'
import type { SideJobRequest, SideJobs } from './side-jobs.js'

/** Side jobs that answer the contract and then each judge call from a list. */
function fakeJobs(contract: object, verdicts: object[]): SideJobs & { calls: SideJobRequest[] } {
  const calls: SideJobRequest[] = []
  let v = 0
  return {
    calls,
    async ask(req) {
      calls.push(req)
      if (req.system.startsWith('Turn a person')) return JSON.stringify(contract)
      return JSON.stringify(verdicts[Math.min(v++, verdicts.length - 1)])
    },
  }
}

const memoryCall = (id: string): TurnEvent => ({
  kind: 'tool_call',
  call: { id, name: 'memory', args: { q: 'flights' } },
})

const kinds = (t: TranscriptItem[]) => t.filter((i) => i.kind === 'finish_check')

describe('numbers', () => {
  it('finds multi-digit numbers and checks them against sources', () => {
    expect(numbersIn('1. Pick the 18:30 train, 59,800 won, 2 seats')).toEqual(['18', '30', '59800'])
    expect(unsourcedNumbers('It is 59,800 won at 18:30', ['price 59800 KRW, departs 18:30'])).toEqual([])
    expect(unsourcedNumbers('It is 61,000 won', ['price 59800'])).toEqual(['61000'])
  })
})

describe('task contract', () => {
  it('parses the small model reply and falls back to the request', async () => {
    const jobs = fakeJobs({ goal: 'g', done_when: ['a'], needs_person: [], risky: true }, [])
    expect(await makeContract(jobs, 'req')).toEqual({
      goal: 'g',
      done_when: ['a'],
      needs_person: [],
      risky: true,
    })
    const broken: SideJobs = {
      async ask() {
        throw new Error('down')
      },
    }
    expect((await makeContract(broken, 'req')).goal).toBe('req')
  })
})

describe('finish check', () => {
  it('sends the turn back with what is missing and the stuck ladder, then passes', async () => {
    const jobs = fakeJobs(
      { goal: 'cheapest flight', done_when: ['3 prices with sources'], needs_person: [], risky: false },
      [
        { done: false, missing: ['only 1 of 3 airlines checked'] },
        { done: true, missing: [] },
      ],
    )
    const seen: TurnInput[] = []
    const brain = scriptedBrain([
      [memoryCall('m1'), { kind: 'turn_end', stop: 'tool' }],
      [
        { kind: 'text', text: 'Found one option.' },
        { kind: 'turn_end', stop: 'done' },
      ],
      [memoryCall('m2'), { kind: 'turn_end', stop: 'tool' }],
      [
        { kind: 'text', text: 'Three options listed.' },
        { kind: 'turn_end', stop: 'done' },
      ],
    ])
    const wrapped = {
      ...brain,
      run(input: TurnInput, handle: Parameters<typeof brain.run>[1]) {
        seen.push(structuredClone(input))
        return brain.run(input, handle)
      },
    }
    const result = await runTurn(
      { brain: wrapped, bridges: makeFakeBridges(), sideJobs: jobs },
      { message: 'cheapest flight' },
    )
    const verdicts = kinds(result.transcript)
    expect(verdicts.map((v) => (v.kind === 'finish_check' ? v.outcome : ''))).toEqual(['continue', 'pass'])
    const note = seen[2]?.messages.at(-1)?.content ?? ''
    expect(note).toContain('only 1 of 3 airlines checked')
    expect(note).toContain(STUCK_LADDER)
    expect(result.transcript.some((t) => t.kind === 'contract')).toBe(true)
    // judge ran on the judge role with the contract and the evidence
    const judge = jobs.calls.find((c) => c.system.startsWith('You check'))
    expect(judge?.role).toBe('judge')
    expect(judge?.prompt).toContain('3 prices with sources')
  })

  it('stops after the same gap twice, and never more than 3 times', async () => {
    const jobs = fakeJobs({ goal: 'g', done_when: ['x'], needs_person: [], risky: false }, [
      { done: false, missing: ['the same thing'] },
    ])
    const rounds: TurnEvent[][] = []
    for (let i = 0; i < 6; i++) {
      rounds.push([memoryCall(`m${i}`), { kind: 'turn_end', stop: 'tool' }])
      rounds.push([
        { kind: 'text', text: 'done?' },
        { kind: 'turn_end', stop: 'done' },
      ])
    }
    const result = await runTurn(
      { brain: scriptedBrain(rounds), bridges: makeFakeBridges(), sideJobs: jobs },
      { message: 'go' },
    )
    const outcomes = kinds(result.transcript).map((v) => (v.kind === 'finish_check' ? v.outcome : ''))
    expect(outcomes).toEqual(['continue', 'stuck'])

    let n = 0
    const changing: SideJobs = {
      async ask(req) {
        if (req.system.startsWith('Turn a person')) return '{"goal":"g","done_when":["x"],"needs_person":[]}'
        return JSON.stringify({ done: false, missing: [`gap ${n++}`] })
      },
    }
    const r2 = await runTurn(
      { brain: scriptedBrain(rounds), bridges: makeFakeBridges(), sideJobs: changing },
      { message: 'go' },
    )
    const o2 = kinds(r2.transcript).map((v) =>
      v.kind === 'finish_check' ? `${v.outcome}${v.reason ? `:${v.reason}` : ''}` : '',
    )
    expect(o2).toEqual(['continue', 'continue', 'continue', 'skip:limit'])
  })

  it('re-checks unsourced numbers even when the judge is satisfied', async () => {
    const jobs = fakeJobs({ goal: 'g', done_when: [], needs_person: [], risky: false }, [
      { done: true, missing: [] },
    ])
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'text', text: 'The ticket is 61,000 won.' },
            { kind: 'turn_end', stop: 'done' },
          ],
          [
            { kind: 'text', text: 'I could not confirm a price.' },
            { kind: 'turn_end', stop: 'done' },
          ],
        ]),
        bridges: makeFakeBridges(),
        sideJobs: jobs,
      },
      { message: 'how much is the ticket?' },
    )
    const v = kinds(result.transcript)
    expect(v[0]?.kind === 'finish_check' && v[0].outcome).toBe('continue')
    expect(v[0]?.kind === 'finish_check' && v[0].unsourced).toEqual(['61000'])
    expect(v[1]?.kind === 'finish_check' && v[1].outcome).toBe('skip')
  })

  it('skips a plain chat answer and a turn waiting on an approval', async () => {
    const jobs = fakeJobs({ goal: 'g', done_when: [], needs_person: [], risky: false }, [
      { done: false, missing: ['x'] },
    ])
    const chat = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'text', text: 'Hi there!' },
            { kind: 'turn_end', stop: 'done' },
          ],
        ]),
        bridges: makeFakeBridges(),
        sideJobs: jobs,
      },
      { message: 'hello' },
    )
    const v = kinds(chat.transcript)[0]
    expect(v?.kind === 'finish_check' && v.reason).toBe('no-work')
  })
})

describe('ask budget', () => {
  it('answers an unneeded question with where to look, and lets a reasoned one through', async () => {
    const jobs = fakeJobs({ goal: 'g', done_when: [], needs_person: [], risky: false }, [
      { done: true, missing: [] },
    ])
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            {
              kind: 'tool_call',
              call: { id: 'a1', name: 'ask', args: { question: 'What is your company name?' } },
            },
            { kind: 'turn_end', stop: 'tool' },
          ],
          [
            {
              kind: 'tool_call',
              call: { id: 'a2', name: 'ask', args: { question: 'Approve 50,000 won?', reason: 'approval' } },
            },
            { kind: 'turn_end', stop: 'tool' },
          ],
        ]),
        bridges: makeFakeBridges(),
        sideJobs: jobs,
      },
      { message: 'fill the form' },
    )
    const results = result.transcript.flatMap((t) => (t.kind === 'tool_result' ? [t.result.content] : []))
    expect(results[0]).toContain('Not sent to the person yet')
    expect(results[0]).toContain('memory')
    expect(results[0]).not.toMatch(/\bstop\b|do not try/i)
    expect(results[1]).toContain('Asked the person')
  })

  it('allows asking when the contract has needs_person items', async () => {
    const jobs = fakeJobs(
      { goal: 'g', done_when: [], needs_person: ['which date they prefer'], risky: false },
      [{ done: true }],
    )
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'tool_call', call: { id: 'a1', name: 'ask', args: { question: 'Friday or Saturday?' } } },
            { kind: 'turn_end', stop: 'tool' },
          ],
        ]),
        bridges: makeFakeBridges(),
        sideJobs: jobs,
      },
      { message: 'book a table this weekend' },
    )
    const r = result.transcript.find((t) => t.kind === 'tool_result')
    expect(r?.kind === 'tool_result' && r.result.content).toContain('Asked the person')
    // waiting on the person: no check
    const v = kinds(result.transcript)[0]
    expect(v?.kind === 'finish_check' && v.reason).toBe('waiting-on-person')
  })
})
