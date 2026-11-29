// The `routines` hand of the code tool (ADR 0074): the same routines as the schedule screen, through the gate.
import type { TurnEvent } from '@dool2/core'
import { InMemoryMemoryStore, scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { InMemoryRoutineStore, ProactiveRunner } from './routines.js'

const code = (id: string, src: string): TurnEvent[] => [
  { kind: 'tool_call', call: { id, name: 'code', args: { code: src } } },
  { kind: 'turn_end', stop: 'tool' },
]
const done: TurnEvent[] = [{ kind: 'turn_end', stop: 'done' }]

function setup(rounds: TurnEvent[][]) {
  const agentd = new Agentd({ brain: scriptedBrain(rounds), bridges: makeFakeBridges(), level: 'ask' })
  const runner = new ProactiveRunner({
    memory: new InMemoryMemoryStore(),
    routines: new InMemoryRoutineStore(),
    run: async () => 'NO_REPORT',
    notify: () => {},
  })
  agentd.useRoutines(runner)
  return { agentd, runner }
}

function results(r: { transcript: readonly { kind: string }[] }): string[] {
  return r.transcript.flatMap((t) =>
    t.kind === 'tool_result' ? [(t as unknown as { result: { content: string } }).result.content] : [],
  )
}

describe('routines hand (ADR 0074)', () => {
  it('adds, lists and changes a routine through the daemon API the screen uses', async () => {
    const { agentd, runner } = setup([
      code(
        'c1',
        'const r = await routines.add({ rrule: "FREQ=DAILY;BYHOUR=8;BYMINUTE=30", prompt: "check the weather" }); return r.id',
      ),
      code(
        'c2',
        'const [r] = await routines.list(); return JSON.stringify(await routines.update(r.id, { enabled: false }))',
      ),
      done,
    ])
    const r = await agentd.send('every morning at 8:30 check the weather')
    expect(r.stop).toBe('done')
    const [routine] = runner.routines()
    expect(routine).toMatchObject({
      rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=30',
      prompt: 'check the weather',
      enabled: false,
    })
    expect(results(r)[1]).toContain('"enabled":false')
  })

  it('a schedule it cannot read comes back with the reason', async () => {
    const { agentd, runner } = setup([
      code('c1', 'await routines.add({ rrule: "FREQ=YEARLY", prompt: "x" })'),
      done,
    ])
    const r = await agentd.send('every year')
    expect(runner.routines()).toHaveLength(0)
    expect(results(r)[0]).toContain('FREQ must be')
  })

  it('deleting a routine waits for the person’s approval', async () => {
    const { agentd, runner } = setup([
      code('c1', 'const [r] = await routines.list(); await routines.remove(r.id)'),
      done,
    ])
    const added = runner.addRoutine('FREQ=WEEKLY;BYDAY=MO', 'weekly report')
    expect(added.ok).toBe(true)
    await agentd.send('stop the weekly report')
    expect(runner.routines()).toHaveLength(1)
    expect(agentd.pending().some((c) => c.label.startsWith('delete routine'))).toBe(true)
  })

  it('without routines running, the hand says so', async () => {
    const agentd = new Agentd({
      brain: scriptedBrain([code('c1', 'await routines.list()'), done]),
      bridges: makeFakeBridges(),
    })
    const r = await agentd.send('what routines do I have?')
    expect(results(r)[0]).toContain('not running')
  })
})
