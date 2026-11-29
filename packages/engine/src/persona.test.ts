import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { runTurn, type StatusItem, type TranscriptItem } from './engine.js'
import { BASE_PROMPT } from './prompt.js'
import { BASE_RULES, PERSONA } from './prompt-files.gen.js'
import { scriptedBrain } from './scripted-brain.js'
import type { SideJobs } from './side-jobs.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

describe('persona prompt from files (ADR 0053)', () => {
  it('the generated module matches prompts/*.md', () => {
    expect(() =>
      execFileSync('node', [join(root, 'scripts/gen-prompts.mjs'), '--check'], { stdio: 'pipe' }),
    ).not.toThrow()
  })

  it('the base prompt is the base rules plus the Korean persona: 해요체, result first, serious around money', () => {
    expect(BASE_PROMPT.startsWith(BASE_RULES)).toBe(true)
    expect(BASE_PROMPT).toContain(PERSONA)
    expect(PERSONA).toContain('해요체')
    expect(PERSONA).toContain('결과를 먼저')
    expect(PERSONA).toContain('돈과 연락 앞에서는 진지하게')
    // the persona is part of the cached stable prefix
    expect(BASE_RULES).toContain('You are Dool2')
  })

  it('stays small (ADR 0045): the global prompt is a few hundred words, not a rulebook', () => {
    expect(BASE_PROMPT.length).toBeLessThan(4_000)
  })
})

describe('progress status line', () => {
  it('streams thinking, checking and continuing as live-only status items', async () => {
    let judged = 0
    const jobs: SideJobs = {
      async ask(req) {
        if (req.system.startsWith('Turn a person')) return '{"goal":"g","done_when":["x"],"needs_person":[]}'
        return judged++ === 0 ? '{"done":false,"missing":["x"]}' : '{"done":true,"missing":[]}'
      },
    }
    const seen: (TranscriptItem | StatusItem)[] = []
    const result = await runTurn(
      {
        brain: scriptedBrain([
          [
            { kind: 'tool_call', call: { id: 'm1', name: 'memory', args: {} } },
            { kind: 'turn_end', stop: 'tool' },
          ],
          [
            { kind: 'text', text: '다 됐어요.' },
            { kind: 'turn_end', stop: 'done' },
          ],
          [
            { kind: 'text', text: '이제 정말 다 됐어요.' },
            { kind: 'turn_end', stop: 'done' },
          ],
        ]),
        bridges: makeFakeBridges(),
        sideJobs: jobs,
      },
      { message: '찾아 줘', onEvent: (i) => seen.push(i) },
    )
    const phases = seen.flatMap((i) => (i.kind === 'status' ? [i.phase] : []))
    expect(phases).toEqual(['thinking', 'checking', 'continuing', 'checking'])
    expect(result.transcript.some((t) => (t as { kind: string }).kind === 'status')).toBe(false)
  })
})
