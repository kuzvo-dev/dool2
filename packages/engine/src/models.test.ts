import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn } from './engine.js'
import { modelForRole, profileFor } from './models.js'
import { createSideJobs, parseJsonObject } from './side-jobs.js'

function fakeBrain(
  id: Brain['id'],
  reply: (input: TurnInput) => TurnEvent[],
  seen: { input: TurnInput; handle: RunHandle }[],
): Brain {
  return {
    id,
    label: 'fake',
    async ready() {
      return true
    },
    async *run(input, handle) {
      seen.push({ input, handle })
      for (const e of reply(input)) yield e
    },
  }
}

describe('model profiles and roles', () => {
  it('routes side roles to the small model and the work to the chosen one', () => {
    expect(modelForRole('claude', 'opus', 'work')).toBe('opus')
    expect(modelForRole('claude', undefined, 'chat')).toBeUndefined()
    expect(modelForRole('claude', 'opus', 'judge')).toBe('haiku')
    expect(modelForRole('claude', undefined, 'summarize')).toBe('haiku')
    expect(modelForRole('pi', 'claude-sonnet-5-5', 'review')).toBe('claude-haiku-5-5')
    // no known small model: stay on the chosen one
    expect(modelForRole('pi', 'some-local-model', 'judge')).toBe('some-local-model')
  })

  it('a more specific key overrides only its own fields', () => {
    expect(profileFor('pi', 'gpt-5.6')).toEqual({ contextWindow: 272_000, smallModel: 'gpt-5.4-mini' })
    expect(profileFor('pi', 'claude-opus-5-5').contextWindow).toBe(200_000)
  })
})

describe('side jobs', () => {
  it('runs on the small model with low effort and no tools', async () => {
    const seen: { input: TurnInput; handle: RunHandle }[] = []
    const brain = fakeBrain(
      'claude',
      () => [
        { kind: 'text', text: ' {"done":true} ' },
        { kind: 'turn_end', stop: 'done' },
      ],
      seen,
    )
    const jobs = createSideJobs(brain, { model: 'opus' })
    const out = await jobs.ask({ role: 'judge', system: 'judge it', prompt: 'answer + evidence' })
    expect(out).toBe('{"done":true}')
    expect(seen[0]?.input.model).toBe('haiku')
    expect(seen[0]?.input.effort).toBe('low')
    expect(seen[0]?.input.system).toBe('judge it')
    expect(seen[0]?.handle.tools).toBeUndefined()
  })

  it('falls back to the chosen model once when the small model fails', async () => {
    const seen: { input: TurnInput; handle: RunHandle }[] = []
    const brain = fakeBrain(
      'codex',
      (input) =>
        input.model === 'gpt-6-luna'
          ? [{ kind: 'turn_end', stop: 'error' }]
          : [
              { kind: 'text', text: 'summary' },
              { kind: 'turn_end', stop: 'done' },
            ],
      seen,
    )
    const out = await createSideJobs(brain, { model: 'gpt-5.6' }).ask({
      role: 'summarize',
      system: 's',
      prompt: 'p',
    })
    expect(out).toBe('summary')
    expect(seen.map((s) => s.input.model)).toEqual(['gpt-6-luna', 'gpt-5.6'])
  })

  it('parses a JSON object out of a wrapped reply', () => {
    expect(parseJsonObject('Sure:\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseJsonObject('no json')).toBeUndefined()
  })

  it('the engine summarizes with the summarize role when side jobs are given', async () => {
    const seen: { input: TurnInput; handle: RunHandle }[] = []
    const work = fakeBrain('claude', () => [{ kind: 'turn_end', stop: 'done' }], seen)
    const sideSeen: { input: TurnInput; handle: RunHandle }[] = []
    const side = fakeBrain(
      'claude',
      () => [
        { kind: 'text', text: '- the gist' },
        { kind: 'turn_end', stop: 'done' },
      ],
      sideSeen,
    )
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: 'y'.repeat(20_000),
    }))
    await runTurn(
      {
        brain: work,
        bridges: makeFakeBridges(),
        context: { contextWindow: 60_000 },
        sideJobs: createSideJobs(side),
      },
      { message: 'go on', history },
    )
    expect(sideSeen[0]?.input.model).toBe('haiku')
    expect(seen[0]?.input.messages[0]?.content).toContain('- the gist')
  })
})
