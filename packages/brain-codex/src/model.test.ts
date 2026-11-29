import { describe, expect, it } from 'vitest'
import { buildCodexArgs } from './args.js'

describe('per-request model (ADR 0051)', () => {
  it('a model on the request wins over the configured one', () => {
    expect(buildCodexArgs({ system: '', messages: [], model: 'small' }, { model: 'big' })).toContain('small')
    expect(buildCodexArgs({ system: '', messages: [] }, { model: 'big' })).toContain('big')
  })
})
