import type { Brain } from '@dool2/brains'
import type { TurnInput } from '@dool2/core'
import { scriptedBrain } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'

describe('Agentd.prewarm (ADR 0073)', () => {
  it('starts the brain with the system prompt the next turn carries', async () => {
    const warmed: string[] = []
    const seen: TurnInput[] = []
    const inner = scriptedBrain([[{ kind: 'turn_end', stop: 'done' }]])
    const brain: Brain = {
      ...inner,
      run(input, handle) {
        seen.push(input)
        return inner.run(input, handle)
      },
      async prewarm({ system }) {
        warmed.push(system)
      },
    }
    const agentd = new Agentd({ brain, bridges: makeFakeBridges() })
    await agentd.prewarm()
    await agentd.send('hello')
    expect(warmed).toHaveLength(1)
    expect(warmed[0]).toBe(seen[0]?.system)
  })

  it('is a no-op while a turn runs and for a brain with nothing to start', async () => {
    let warmed = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const inner = scriptedBrain([[{ kind: 'turn_end', stop: 'done' }]])
    const brain: Brain = {
      ...inner,
      async *run(input, handle) {
        await gate
        yield* inner.run(input, handle)
      },
      async prewarm() {
        warmed++
      },
    }
    const agentd = new Agentd({ brain, bridges: makeFakeBridges() })
    const turn = agentd.send('hello')
    await new Promise((r) => setTimeout(r, 5))
    await agentd.prewarm()
    expect(warmed).toBe(0)
    release()
    await turn
    const plain = new Agentd({ brain: scriptedBrain([]), bridges: makeFakeBridges() })
    await expect(plain.prewarm()).resolves.toBeUndefined()
  })
})
