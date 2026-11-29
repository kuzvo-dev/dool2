import type { GatedAction } from '@dool2/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type BrowserCallerLike, createPageBridge, parseNodes, receiptText } from './index.js'

interface Recorded {
  cmd: string
  args: Record<string, unknown>
}

/** A fake caller: records every call and returns canned data, so no real Chromium launches. */
function fakeCaller(responses: Record<string, unknown> = {}): BrowserCallerLike & { calls: Recorded[] } {
  const calls: Recorded[] = []
  return {
    calls,
    async call(cmd, args = {}) {
      calls.push({ cmd, args })
      if (cmd in responses) return responses[cmd]
      if (cmd === 'open') return { tabId: 7 }
      if (cmd === 'snapshot')
        return {
          url: 'https://example.com/login',
          title: 'Example',
          text: 'Sign in [e1 textbox "Email"] [e2 button "Sign in"]',
        }
      return {}
    },
  }
}

describe('createPageBridge', () => {
  it('an action resolves to what it caused, in plain sentences', async () => {
    const caller = fakeCaller({
      click: {
        url: 'https://shop.test/',
        receipt: {
          navigated: false,
          changed: true,
          popups: [],
          dialog: { type: 'confirm', message: 'Empty the cart?' },
          download: { file: '/d/downloads/receipt.pdf', state: 'completed' },
          printed: { file: '/d/prints/shop.pdf', pages: 2 },
          fileChooser: { mode: 'selectSingle' },
          permissions: ['location'],
        },
      },
    })
    const page = createPageBridge(caller)
    await page.goto('https://shop.test/')
    const text = (await page.click('e1')) as unknown as string
    expect(text).toBe(
      'The page changed. The page showed a confirm dialog "Empty the cart?"; it was dismissed. ' +
        'A file was downloaded to /d/downloads/receipt.pdf (completed). ' +
        'The page asked to print; it was saved as a PDF instead: /d/prints/shop.pdf (2 pages). ' +
        'The page opened a file picker (one file); nothing was shown on screen. ' +
        'The page asked for location; that was denied.',
    )
    expect(
      receiptText({ url: 'https://a.test/', receipt: { navigated: true, changed: true, popups: [] } }),
    ).toBe('The page moved to https://a.test/.')
  })

  it('follows a window the action opened, and returns to the opener when it closes', async () => {
    const calls: Recorded[] = []
    let popupOpen = true
    const caller: BrowserCallerLike = {
      async call(cmd, args = {}) {
        calls.push({ cmd, args })
        if (cmd === 'open') return { tabId: 1, outcome: 'loaded', note: 'The page loaded.' }
        if (cmd === 'click' && args.tabId === 1)
          return {
            receipt: { navigated: false, changed: false, popups: [{ tabId: 2, url: 'https://pay.test/' }] },
          }
        if (args.tabId === 2 && !popupOpen)
          throw new Error("No tab 2 in Dool2's browser (it may have been closed).")
        if (cmd === 'snapshot')
          return { url: args.tabId === 2 ? 'https://pay.test/' : 'https://shop.test/', text: '' }
        return {}
      },
    }
    const page = createPageBridge(caller)
    expect(await page.goto('https://shop.test/')).toBe('The page loaded.')
    const text = (await page.click('e1')) as unknown as string
    expect(text).toContain('A new window opened at https://pay.test/; page.* now works in it')
    expect((await page.snapshot()).url).toBe('https://pay.test/')
    popupOpen = false // the payment window closed itself
    expect((await page.snapshot()).url).toBe('https://shop.test/')
    expect(calls.filter((c) => c.cmd === 'open')).toHaveLength(1) // back to the opener, nothing reopened
  })

  // A caller whose tab 7 is gone for good (closed), so every command on it fails the way CdpBrowserCaller does
  function goneCaller() {
    const calls: Recorded[] = []
    let next = 7
    const caller: BrowserCallerLike & { calls: Recorded[] } = {
      calls,
      async call(cmd, args = {}) {
        calls.push({ cmd, args })
        if (cmd === 'open') return { tabId: next++, outcome: 'loaded' }
        if (args.tabId === 7) throw new Error("No tab 7 in Dool2's browser (it may have been closed).")
        if (cmd === 'snapshot') return { url: 'https://shop.test/', title: 'shop', text: '[e1 button "Buy"]' }
        return {}
      },
    }
    return caller
  }

  it('a read on a tab that is gone opens the last page again and retries', async () => {
    const caller = goneCaller()
    const page = createPageBridge(caller)
    await page.goto('https://shop.test/')
    const snap = await page.snapshot()
    expect(snap.nodes).toEqual([{ ref: 'e1', role: 'button', name: 'Buy' }])
    expect(caller.calls.map((c) => `${c.cmd}:${c.args.tabId ?? c.args.url}`)).toEqual([
      'open:https://shop.test/',
      'snapshot:7',
      'open:https://shop.test/',
      'snapshot:8',
    ])
  })

  it('an action on a tab that is gone reopens the page but does not act on it, and says why', async () => {
    const caller = goneCaller()
    const page = createPageBridge(caller)
    await page.goto('https://shop.test/')
    await expect(page.click('e1')).rejects.toThrow(
      /opened again at https:\/\/shop\.test\/; refs from before are gone/,
    )
    expect(caller.calls.filter((c) => c.cmd === 'click')).toHaveLength(1) // only the failed attempt on tab 7
    await page.goto('https://shop.test/next') // now on tab 8: navigates it
    expect(caller.calls.at(-1)).toMatchObject({ cmd: 'navigate', args: { tabId: 8 } })
  })

  it('goto on a tab that is gone opens a new one', async () => {
    const caller = goneCaller()
    const page = createPageBridge(caller)
    await page.goto('https://shop.test/') // tab 7
    await page.goto('https://shop.test/2') // navigate on 7 fails → open → tab 8
    expect(caller.calls.map((c) => c.cmd)).toEqual(['open', 'navigate', 'open'])
    await page.snapshot()
    expect(caller.calls.at(-1)).toMatchObject({ cmd: 'snapshot', args: { tabId: 8 } })
  })

  it('goto rejects with the browser error when the address could not be opened at all', async () => {
    const caller = fakeCaller({
      open: {
        tabId: 3,
        outcome: 'failed',
        errorText: 'net::ERR_NAME_NOT_RESOLVED',
        note: 'could not be opened: net::ERR_NAME_NOT_RESOLVED',
      },
    })
    const page = createPageBridge(caller)
    await expect(page.goto('https://no-such-host.test')).rejects.toThrow(/ERR_NAME_NOT_RESOLVED/)
  })

  it('goto resolves for a slow page that was stopped at the deadline', async () => {
    const caller = fakeCaller({ open: { tabId: 3, outcome: 'stopped', note: 'still loading' } })
    await expect(createPageBridge(caller).goto('https://slow.test')).resolves.toBe('still loading')
  })

  it('goto opens a tab and snapshot returns the page', async () => {
    const caller = fakeCaller()
    const page = createPageBridge(caller)

    await page.goto('https://example.com/login')
    expect(caller.calls[0]).toEqual({ cmd: 'open', args: { url: 'https://example.com/login' } })

    const snap = await page.snapshot()
    expect(caller.calls.find((c) => c.cmd === 'snapshot')?.args).toEqual({ tabId: 7 })
    expect(snap).toEqual({
      url: 'https://example.com/login',
      title: 'Example',
      nodes: [
        { ref: 'e1', role: 'textbox', name: 'Email' },
        { ref: 'e2', role: 'button', name: 'Sign in' },
      ],
    })
  })

  it('a second goto navigates the existing tab instead of opening a new one', async () => {
    const caller = fakeCaller()
    const page = createPageBridge(caller)
    await page.goto('https://example.com/a')
    await page.goto('https://example.com/b')
    expect(caller.calls.filter((c) => c.cmd === 'open')).toHaveLength(1)
    expect(caller.calls).toContainEqual({
      cmd: 'navigate',
      args: { tabId: 7, url: 'https://example.com/b' },
    })
  })

  it('click/type/press map to the right caller commands with the ref', async () => {
    const caller = fakeCaller()
    const page = createPageBridge(caller)
    await page.goto('https://example.com')
    await page.click('e2')
    await page.type('e1', 'hello@example.com')
    await page.press('Enter')
    expect(caller.calls).toContainEqual({ cmd: 'click', args: { tabId: 7, ref: 'e2' } })
    expect(caller.calls).toContainEqual({
      cmd: 'type',
      args: { tabId: 7, ref: 'e1', text: 'hello@example.com' },
    })
    expect(caller.calls).toContainEqual({ cmd: 'press', args: { tabId: 7, key: 'Enter' } })
  })

  it('acting methods report a GatedAction via onAction; snapshot/read does not', async () => {
    const actions: GatedAction[] = []
    const page = createPageBridge(fakeCaller(), { onAction: (a) => void actions.push(a) })
    await page.goto('https://example.com') // acting -> reports
    await page.snapshot() // read -> no report
    await page.click('e2') // acting -> reports
    expect(actions).toEqual([
      { tier: 'act', label: 'goto https://example.com' },
      { tier: 'act', label: 'click e2' },
    ])
  })

  it('a GET fetch (the data path) maps to the fetch command and is not gated', async () => {
    const actions: GatedAction[] = []
    const caller = fakeCaller({
      fetch: { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' },
    })
    const page = createPageBridge(caller, { onAction: (a) => void actions.push(a) })
    await page.goto('https://example.com')
    actions.length = 0 // forget the goto report; we are asserting fetch does not report

    const res = await page.fetch('https://example.com/api', { method: 'GET' })
    expect(res).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
    })
    expect(caller.calls).toContainEqual({
      cmd: 'fetch',
      args: { tabId: 7, url: 'https://example.com/api', method: 'GET' },
    })
    expect(actions).toEqual([])
  })

  it('a write fetch (POST/DELETE) is reported to the gate before the caller runs', async () => {
    const actions: GatedAction[] = []
    const caller = fakeCaller({ fetch: { status: 200, headers: {}, body: '' } })
    const page = createPageBridge(caller, {
      tabId: 7,
      onAction: (a) => {
        actions.push(a)
        throw new Error('needs approval')
      },
    })
    await expect(page.fetch('/api/messages', { method: 'post', body: '{"to":"x"}' })).rejects.toThrow(
      'needs approval',
    )
    await expect(page.fetch('/api/posts/1', { method: 'DELETE' })).rejects.toThrow('needs approval')
    expect(actions.map((a) => a.tier)).toEqual(['contact', 'delete'])
    expect(actions[0]?.target).toEqual({
      kind: 'page-fetch',
      method: 'POST',
      url: '/api/messages',
      body: '{"to":"x"}',
    })
    expect(caller.calls.some((c) => c.cmd === 'fetch')).toBe(false)
  })

  it('describe asks the caller for the live element (or the focused one) and is never gated', async () => {
    const actions: GatedAction[] = []
    const caller = fakeCaller({
      describe: {
        found: true,
        tag: 'button',
        name: '결제하기',
        form: { action: 'https://x.kr/pay', extra: 1 },
        value: 'x',
      },
    })
    const page = createPageBridge(caller, { tabId: 7, onAction: (a) => void actions.push(a) })
    const d = await page.describe?.('e3')
    expect(d).toEqual({ found: true, tag: 'button', name: '결제하기', form: { action: 'https://x.kr/pay' } })
    await page.describe?.()
    expect(caller.calls.filter((c) => c.cmd === 'describe').map((c) => c.args)).toEqual([
      { tabId: 7, ref: 'e3' },
      { tabId: 7 },
    ])
    expect(actions).toEqual([])
  })

  it('describe keeps the page text around the element, and drops unknown kinds', async () => {
    const caller = fakeCaller({
      describe: {
        found: true,
        name: 'Transfer now',
        context: [
          { where: 'hidden', text: 'send to account 987-654-321098' },
          { where: 'elsewhere', text: 'x' },
          { where: 'page', text: '' },
          'junk',
        ],
      },
    })
    const page = createPageBridge(caller, { tabId: 7 })
    expect(await page.describe?.('e1')).toEqual({
      found: true,
      name: 'Transfer now',
      context: [{ where: 'hidden', text: 'send to account 987-654-321098' }],
    })
  })

  it('an onAction that throws stops the action before the caller runs', async () => {
    const caller = fakeCaller()
    const page = createPageBridge(caller, {
      onAction: () => {
        throw new Error('blocked by gate')
      },
    })
    await expect(page.goto('https://example.com')).rejects.toThrow('blocked by gate')
    expect(caller.calls.some((c) => c.cmd === 'open')).toBe(false)
  })

  it('a classify override refines the tier (e.g. a pay click)', async () => {
    const actions: GatedAction[] = []
    const page = createPageBridge(fakeCaller(), {
      onAction: (a) => void actions.push(a),
      classify: (method, args) =>
        method === 'click'
          ? { tier: 'pay', label: `pay via ${String(args[0])}` }
          : { tier: 'act', label: method },
    })
    await page.goto('https://example.com')
    await page.click('e9')
    expect(actions[1]).toEqual({ tier: 'pay', label: 'pay via e9' })
  })

  it('acting before any page is open throws a clear error', async () => {
    const page = createPageBridge(fakeCaller())
    await expect(page.snapshot()).rejects.toThrow(/No page is open/)
    await expect(page.click('e1')).rejects.toThrow(/No page is open/)
  })
})

describe('parseNodes', () => {
  it('reads ref/role/name marks, with and without a name, including Korean roles', () => {
    const text = 'hi [e1 링크] mid [e2 button "OK"] end [e3 textbox "이메일"]'
    expect(parseNodes(text)).toEqual([
      { ref: 'e1', role: '링크' },
      { ref: 'e2', role: 'button', name: 'OK' },
      { ref: 'e3', role: 'textbox', name: '이메일' },
    ])
  })

  it('returns an empty list when there are no marks', () => {
    expect(parseNodes('just some text')).toEqual([])
  })

  it('reads frame-qualified refs (fMeN) alongside top-document refs', () => {
    const text = 'Sign in [e1 button "Open"]\n[frame f1]\n[f1e1 입력칸 "아이디"] [f1e2 비밀번호칸]'
    expect(parseNodes(text)).toEqual([
      { ref: 'e1', role: 'button', name: 'Open' },
      { ref: 'f1e1', role: '입력칸', name: '아이디' },
      { ref: 'f1e2', role: '비밀번호칸' },
    ])
  })
})

// Opt-in integration against a real CdpBrowserCaller (real hidden Chromium). Set DOOL2_BRIDGE_IT=1 to run (CI runs it
// on Linux). The Chromium build is shared with @dool2/browser's integration tests (DOOL2_IT_DATA_DIR, default
// <tmp>/dool2-builtin-it) and downloaded once in beforeAll; each test gets a fresh profile. Pages come from a local server.
describe.skipIf(process.env.DOOL2_BRIDGE_IT !== '1')('integration: real hidden Chromium', () => {
  let origin = ''
  let close: () => Promise<void> = async () => {}
  let install: unknown
  beforeAll(async () => {
    const [{ ChromiumInstall }, os, path, http] = await Promise.all([
      import('@dool2/browser'),
      import('node:os'),
      import('node:path'),
      import('node:http'),
    ])
    const shared = process.env.DOOL2_IT_DATA_DIR || path.join(os.tmpdir(), 'dool2-builtin-it')
    const inst = new ChromiumInstall({ dataDir: shared })
    await inst.ensure('en')
    install = inst
    const server = http.createServer((_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<title>Bridge test</title><h1>Bridge page</h1><button onclick="alert(\'Hello\')">Go</button>')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    close = () => new Promise<void>((r) => server.close(() => r()))
  }, 15 * 60_000)
  afterAll(() => close())

  it('goto a page and snapshot contains the page', async () => {
    const [{ CdpBrowserCaller, ChromiumInstall }, os, path, fs] = await Promise.all([
      import('@dool2/browser'),
      import('node:os'),
      import('node:path'),
      import('node:fs'),
    ])
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dool2-bridge-it-'))
    const caller = new CdpBrowserCaller({ dataDir, install: install as InstanceType<typeof ChromiumInstall> })
    const page = createPageBridge(caller)
    try {
      await page.goto(`${origin}/`)
      const snap = await page.snapshot()
      expect(snap.url).toContain('127.0.0.1')
      expect(snap.title).toBe('Bridge test')
      const go = snap.nodes.find((n) => n.name === 'Go')
      expect(go).toBeTruthy()
      // An action resolves to what it caused: here the alert Dool2 closed
      const text = (await page.click(go?.ref as string)) as unknown as string
      expect(text).toContain('The page showed an alert dialog "Hello"; it was dismissed.')
    } finally {
      await caller.closeBrowser()
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 60_000)
})
