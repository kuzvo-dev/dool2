import { describe, expect, it } from 'vitest'
import { buildClaudeArgs } from './args.js'

describe('per-request model (ADR 0051)', () => {
  it('a model on the request wins over the configured one', () => {
    const args = buildClaudeArgs({ system: '', messages: [], model: 'haiku' }, { model: 'opus' })
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'haiku'])
  })
  it('falls back to the configured model', () => {
    const args = buildClaudeArgs({ system: '', messages: [] }, { model: 'opus' })
    expect(args[args.indexOf('--model') + 1]).toBe('opus')
  })
})
