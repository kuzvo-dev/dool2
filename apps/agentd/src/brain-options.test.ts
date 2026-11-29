import type { Brain } from '@dool2/brains'
import { scriptedBrain } from '@dool2/engine'
import { describe, expect, it } from 'vitest'
import { detectBrains, pickBrain, SwitchableBrain } from './brain-options.js'

describe('detectBrains', () => {
  it('lists every choice with its state, without running a paid turn', async () => {
    const options = await detectBrains({
      which: async (name) => (name === 'claude' ? '/usr/local/bin/claude' : undefined),
      // The sign-in check is the program's own `auth status`; here it says signed in.
      loginProbe: async () => true,
      hasApiKey: false,
    })
    expect(options).toEqual([
      { id: 'claude', state: 'ready' },
      { id: 'codex', state: 'missing' },
      { id: 'pi', state: 'needs-key' },
      { id: 'demo', state: 'ready' },
    ])
  })

  it('tells an installed but signed-out program apart', async () => {
    const options = await detectBrains({ which: async () => '/bin/x', loginProbe: async () => false })
    expect(options.find((o) => o.id === 'claude')?.state).toBe('signed-out')
  })
})

describe('pickBrain', () => {
  const opts = [
    { id: 'claude' as const, state: 'ready' as const },
    { id: 'codex' as const, state: 'ready' as const },
    { id: 'pi' as const, state: 'needs-key' as const },
    { id: 'demo' as const, state: 'ready' as const },
  ]
  it('keeps the saved choice while it is ready, else Claude Code, else Codex, else the demo', () => {
    expect(pickBrain(opts, 'codex')).toBe('codex')
    expect(pickBrain(opts, 'pi')).toBe('claude')
    expect(pickBrain(opts)).toBe('claude')
    const noClaude = opts.map((o) => (o.id === 'claude' ? { ...o, state: 'missing' as const } : o))
    expect(pickBrain(noClaude)).toBe('codex')
    expect(pickBrain([{ id: 'demo', state: 'ready' }])).toBe('demo')
  })
})

describe('SwitchableBrain', () => {
  it('runs the new brain from the next turn and closes the old one', async () => {
    let closed = false
    const a: Brain = {
      ...scriptedBrain([[{ kind: 'text', text: 'A' }]]),
      close: async () => {
        closed = true
      },
    }
    const b = { ...scriptedBrain([[{ kind: 'text', text: 'B' }]]), id: 'claude' as const, label: 'B' }
    const s = new SwitchableBrain(a, 'demo')
    expect(s.real).toBe(false)
    await s.set(b, 'claude')
    expect(closed).toBe(true)
    expect(s.real).toBe(true)
    expect(s.id).toBe('claude')
    const out: string[] = []
    for await (const e of s.run({ system: '', messages: [] }, { toolResult() {}, steer() {}, abort() {} }))
      if (e.kind === 'text') out.push(e.text)
    expect(out).toEqual(['B'])
  })
})
