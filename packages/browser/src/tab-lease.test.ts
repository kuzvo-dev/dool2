import { describe, expect, it } from 'vitest'
import { leaseSite, readOnlyRefusal, TabLedger } from './tab-lease.js'

/** A caller that records commands and opens numbered tabs. */
function fakeCaller() {
  const calls: { cmd: string; args: Record<string, unknown> }[] = []
  const open = new Map<number, string>()
  let next = 1
  return {
    calls,
    open,
    async call(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
      calls.push({ cmd, args })
      if (cmd === 'open') {
        const tabId = next++
        open.set(tabId, String(args.url))
        return { tabId, url: args.url, outcome: 'loaded' }
      }
      if (cmd === 'close') {
        open.delete(Number(args.tabId))
        return {}
      }
      if (cmd === 'tabs')
        return { tabs: [...open].map(([tabId, url]) => ({ tabId, url, title: '', active: false })) }
      if (cmd === 'navigate') {
        open.set(Number(args.tabId), String(args.url))
        return { url: args.url }
      }
      if (cmd === 'click' && args.ref === 'popup') {
        const tabId = next++
        open.set(tabId, 'https://pop.test/')
        return { receipt: { popups: [{ tabId, url: 'https://pop.test/' }] } }
      }
      return { ok: true }
    },
  }
}

describe('TabLedger', () => {
  it('opens lease tabs in the background and scopes the lease to its own tabs', async () => {
    const c = fakeCaller()
    const main = (await c.call('open', { url: 'https://main.test/' })) as { tabId: number }
    const ledger = new TabLedger(c)
    const a = ledger.lease({ owner: 'task-a' })
    const r = (await a.caller.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    expect(c.calls.at(-1)?.args.background).toBe(true)
    expect(a.tabs()).toEqual([r.tabId])
    expect(a.sites()).toEqual(['shop.test'])
    await expect(a.caller.call('snapshot', { tabId: main.tabId })).rejects.toThrow(
      /not one of this sub-agent/,
    )
    const listed = (await a.caller.call('tabs')) as { tabs: { tabId: number }[] }
    expect(listed.tabs.map((t) => t.tabId)).toEqual([r.tabId])
  })

  it('refuses a site another lease is on, and frees it on release', async () => {
    const c = fakeCaller()
    const ledger = new TabLedger(c)
    const a = ledger.lease({ owner: 'task-a' })
    const b = ledger.lease({ owner: 'task-b' })
    await a.caller.call('open', { url: 'https://www.shop.test/x' })
    await expect(b.caller.call('open', { url: 'https://shop.test/y' })).rejects.toThrow(/task-a.*shop\.test/)
    const other = (await b.caller.call('open', { url: 'https://other.test/' })) as { tabId: number }
    await expect(
      b.caller.call('navigate', { tabId: other.tabId, url: 'https://shop.test/' }),
    ).rejects.toThrow(/one sub-agent works on a site at a time/)
    await a.release()
    await expect(
      b.caller.call('navigate', { tabId: other.tabId, url: 'https://shop.test/' }),
    ).resolves.toBeTruthy()
  })

  it('closes every tab on release, popups included, and refuses later calls', async () => {
    const c = fakeCaller()
    const ledger = new TabLedger(c)
    const a = ledger.lease({ owner: 'task-a' })
    const { tabId } = (await a.caller.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    await a.caller.call('click', { tabId, ref: 'popup' })
    expect(a.tabs()).toHaveLength(2)
    await a.release()
    expect(c.open.size).toBe(0)
    expect(ledger.size).toBe(0)
    await expect(a.caller.call('snapshot', { tabId })).rejects.toThrow(/has finished/)
    await a.release() // idempotent
  })

  it('a read-only lease refuses calls above reading', async () => {
    const c = fakeCaller()
    const ledger = new TabLedger(c)
    const e = ledger.lease({ owner: 'task-e', readOnly: true })
    const { tabId } = (await e.caller.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    await expect(e.caller.call('click', { tabId, ref: 'e1' })).resolves.toBeTruthy()
    await expect(e.caller.call('press', { tabId, key: 'ArrowDown' })).resolves.toBeTruthy()
    await expect(e.caller.call('fetch', { tabId, url: '/api' })).resolves.toBeTruthy()
    await expect(e.caller.call('type', { tabId, ref: 'e2', text: 'x' })).rejects.toThrow(/Refused/)
    await expect(e.caller.call('press', { tabId, key: 'Enter' })).rejects.toThrow(/submit key/)
    await expect(e.caller.call('fetch', { tabId, url: '/api', method: 'POST' })).rejects.toThrow(/POST/)
    expect(c.calls.some((x) => x.cmd === 'type')).toBe(false)
  })

  it('focus stays in the background; releaseAll closes everything', async () => {
    const c = fakeCaller()
    const ledger = new TabLedger(c)
    const a = ledger.lease({ owner: 'a' })
    const { tabId } = (await a.caller.call('open', { url: 'https://a.test/' })) as { tabId: number }
    await a.caller.call('focus', { tabId })
    expect(c.calls.some((x) => x.cmd === 'focus')).toBe(false)
    await ledger.releaseAll()
    expect(c.open.size).toBe(0)
  })
})

describe('helpers', () => {
  it('leaseSite and readOnlyRefusal', () => {
    expect(leaseSite('https://WWW.Shop.test/a')).toBe('shop.test')
    expect(leaseSite('about:blank')).toBeUndefined()
    expect(readOnlyRefusal('snapshot', {})).toBeUndefined()
    expect(readOnlyRefusal('input', {})).toMatch(/acts on the page/)
  })
})
