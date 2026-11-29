import { describe, expect, it } from 'vitest'
import { makeClaudeParser } from './parse.js'

describe('claude result usage (ADR 0050)', () => {
  it('reports the turn usage with cache reads/writes before turn_end', () => {
    const p = makeClaudeParser({ toolsViaMcp: true })
    const ev = p.push({
      type: 'result',
      subtype: 'success',
      usage: {
        input_tokens: 10,
        output_tokens: 50,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 0,
      },
    })
    expect(ev).toEqual([
      { kind: 'usage', usage: { input: 10, output: 50, cacheRead: 9000 } },
      { kind: 'turn_end', stop: 'done' },
    ])
  })

  it('emits no usage when the result line has none', () => {
    const p = makeClaudeParser()
    expect(p.push({ type: 'result', subtype: 'success' })).toEqual([{ kind: 'turn_end', stop: 'done' }])
  })
})
