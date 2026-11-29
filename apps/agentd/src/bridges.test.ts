import { describe, expect, it } from 'vitest'
import { buildHostBridges } from './bridges.js'

/** A browser caller that opens numbered tabs and answers snapshots; no Chromium. */
function fakeCaller() {
  const calls: { cmd: string; args: Record<string, unknown> }[] = []
  const open = new Set<number>()
  let next = 1
  return {
    calls,
    open,
    async call(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
      calls.push({ cmd, args })
      if (cmd === 'open') {
        const tabId = next++
        open.add(tabId)
        return { tabId, url: args.url, outcome: 'loaded', note: 'The page loaded.' }
      }
      if (cmd === 'close') {
        open.delete(Number(args.tabId))
        return {}
      }
      if (cmd === 'snapshot') return { text: '[e1] link "More"', url: 'https://shop.test/', title: 'Shop' }
      return { url: 'https://shop.test/' }
    },
    async enableNetwork() {},
    onNetwork() {
      return () => {}
    },
  }
}

describe('buildHostBridges openTab (ADR 0070)', () => {
  it('gives each sub-agent its own background tab, read-only for explore, closed on finish', async () => {
    const caller = fakeCaller()
    const built = buildHostBridges({ caller })
    expect(built.openTab).toBeDefined()
    const tab = await built.openTab?.({ id: 'task-1', kind: 'explore' })
    if (!tab) throw new Error('no tab')
    await tab.bridges.page.goto('https://shop.test/')
    expect(caller.calls.find((c) => c.cmd === 'open')?.args.background).toBe(true)
    await tab.bridges.page.click('e1')
    await expect(tab.bridges.page.type('e1', 'hello')).rejects.toThrow(/Refused/)
    expect(caller.calls.some((c) => c.cmd === 'type')).toBe(false)
    expect(caller.open.size).toBe(1)
    await tab.close()
    expect(caller.open.size).toBe(0)
  })

  it('a work sub-agent may type; two sub-agents never share a site', async () => {
    const caller = fakeCaller()
    const built = buildHostBridges({ caller })
    const a = await built.openTab?.({ id: 'task-a', kind: 'work' })
    const b = await built.openTab?.({ id: 'task-b', kind: 'explore' })
    if (!a || !b) throw new Error('no tab')
    await a.bridges.page.goto('https://shop.test/')
    await a.bridges.page.type('e1', 'hello')
    await expect(b.bridges.page.goto('https://shop.test/other')).rejects.toThrow(/task-a/)
    await built.close()
    expect(caller.open.size).toBe(0)
  })

  it('the fake page has no sub-agent tabs', () => {
    expect(buildHostBridges().openTab).toBeUndefined()
  })
})
