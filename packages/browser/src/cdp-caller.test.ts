import { describe, expect, it } from 'vitest'
import {
  assertUndetectable,
  CdpBrowserCaller,
  type CdpBrowserLike,
  type CdpPageLike,
  guardPage,
} from './cdp-caller.js'

// The daemon's SNAP_ROLES (apps/daemon/src/region/kr/browser.ts) and parseRefs regex, inlined so this package test
// stays independent. A snapshot's text must carry marks this matches.
const SNAP_ROLES = '링크|버튼|입력칸|검색칸|비밀번호칸|체크박스|라디오|스위치|탭|메뉴|선택지|선택 상자|항목'
// Matches top-document refs (eN) and frame-qualified refs (fMeN), mirroring the daemon's parseRefs.
function parseRefs(text: string): Map<string, { role: string; name: string }> {
  const re = new RegExp(`\\[((?:f\\d+)?e\\d+) (${SNAP_ROLES})(?: "([^"]*)")?[^\\]]*\\]`, 'g')
  const refs = new Map<string, { role: string; name: string }>()
  for (const m of text.matchAll(re)) refs.set(m[1] as string, { role: m[2] ?? '', name: m[3] ?? '' })
  return refs
}

const SNAP_TEXT =
  '# 두리 쇼핑\n여기에서 찾아보세요 [e1 검색칸 "검색어"] [e2 버튼 "검색"]\n약관 동의 [e3 체크박스 "동의"] [e4 링크 "자세히"]'

// A fake %PDF with two /Type /Page objects, so pdf reports pages: 2
const FAKE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type /Page >>endobj\n2 0 obj<</Type /Page >>endobj\n',
).toString('base64')

interface FrameBoxFake {
  x: number
  y: number
  w: number
  h: number
  visible: boolean
}
interface FrameWalkFake {
  text: string
  frames?: FrameBoxFake[]
  /** What the walk returns for scope:'viewport' (default: same as `text`). Lets a test show viewport vs full lists */
  viewportText?: string
  /** Interactive marks sitting above/below the viewport (reported by the walk, turned into the "+N more" note) */
  above?: number
  below?: number
}
interface PrepFake {
  found: boolean
  x?: number
  y?: number
  w?: number
  h?: number
}

/** One element of a fake frame's live DOM: what the walk lists and what a ref binds to (by its backendNodeId `id`) */
interface FakeEl {
  id: number
  role: string
  name: string
  /** Hidden now (e.g. a closed modal): still attached, not shown */
  hidden?: boolean
  /** Where it sits (its prep result); default: the frame's prep, else (100,200) 50×20 */
  at?: PrepFake
}

/** Parse the marks of a walk text into fake elements, in order (what a real walk would have counted) */
function elsFromText(text: string, idOf: (key: string) => number): FakeEl[] {
  const out: FakeEl[] = []
  const re = /\[((?:f\d+)?e\d+) (\S+?)(?: "([^"]*)")?\]/g
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const role = m[2] ?? ''
    const name = m[3] ?? ''
    out.push({ id: idOf(`${m[1]}|${role}|${name}`), role, name })
  }
  return out
}

/**
 * A fake CDP session (used both for a page and for a cross-origin child frame). It records every command, maps each
 * isolated world back to its frameId (so a per-frame walk/prep answers for the right frame), and keeps a tiny live DOM
 * per frame: by default the elements named by the frame's walk text (in order), or whatever a test set with setLive to
 * simulate the page changing after a snapshot. The walk returns those elements by reference (getProperties/describeNode
 * hand out their backendNodeIds), resolveNode finds a node by id, and the prep function answers for the element found
 * by node, index or role+name — the way PREP_FN would. No real JS or browser is involved.
 */
class FakeSession {
  readonly sent: { method: string; params?: Record<string, unknown> }[] = []
  /** How many DOM walks (FRAME_WALK_FN callFunctionOn) this session ran — the cache spy asserts against it */
  walks = 0
  /** The frame document's loaderId; bump it to simulate a navigation */
  loaderId = 'L1'
  private readonly ctxFrame = new Map<number, string>()
  /** Contexts gone with their document (a navigation); a call into one fails the way DevTools does */
  private readonly dead = new Set<number>()
  private readonly live = new Map<string, FakeEl[]>()
  private readonly derived = new Map<string, { text: string; els: FakeEl[] }>()
  private readonly nodes = new Map<number, { el: FakeEl; frameId: string }>()
  private readonly walkObjects = new Map<string, { data: string; els: FakeEl[] }>()
  private readonly ids = new Map<string, number>()
  private nextId = 1000
  private nextObj = 1
  /** Simulates the frame navigating: every isolated-world context made so far is gone */
  dropContexts(): void {
    for (const ctx of this.ctxFrame.keys()) this.dead.add(ctx)
  }
  private nextCtx = 10
  constructor(
    private readonly topFrameId: string,
    private readonly frameWalk: Record<string, FrameWalkFake>,
    private readonly framePrep: Record<string, PrepFake>,
    private readonly fallbackSnapshot?: string,
    private readonly fallbackPrep?: PrepFake,
  ) {}
  /** The frame's live elements now (shown or not) */
  liveOf(frameId: string): FakeEl[] {
    const set = this.live.get(frameId)
    if (set) return set
    const w = this.frameWalk[frameId] ?? { text: this.fallbackSnapshot ?? '' }
    // The same text keeps the same element objects (so a test can change one in place); new text derives new ones
    const seen = this.derived.get(frameId)
    if (seen && seen.text === w.text) return seen.els
    const els = elsFromText(w.text, (key) => {
      const k = `${frameId}|${key}`
      let id = this.ids.get(k)
      if (id === undefined) {
        id = this.nextId++
        this.ids.set(k, id)
      }
      return id
    })
    for (const el of els) this.nodes.set(el.id, { el, frameId })
    this.derived.set(frameId, { text: w.text, els })
    return els
  }
  /** Replace a frame's live DOM (the page changed after the snapshot); reuse elements from liveOf to keep their ids */
  setLive(frameId: string, els: FakeEl[]): void {
    for (const el of els) this.nodes.set(el.id, { el, frameId })
    this.live.set(frameId, els)
  }
  /** A new element that was not there at snapshot time */
  newEl(role: string, name: string, at?: PrepFake): FakeEl {
    return { id: this.nextId++, role, name, ...(at ? { at } : {}) }
  }
  private prepAt(frameId: string, el: FakeEl): PrepFake {
    return (
      el.at ?? this.framePrep[frameId] ?? this.fallbackPrep ?? { found: true, x: 100, y: 200, w: 50, h: 20 }
    )
  }
  /** What PREP_FN would answer for `el` (or no element) under `want` and `mode` */
  private prep(
    frameId: string,
    el: FakeEl | undefined,
    attached: boolean,
    mode: string,
    want: Record<string, unknown>,
    index: number,
  ) {
    if (!el) return { found: false, count: 0 }
    const at = this.prepAt(frameId, el)
    if (at.found === false) return { found: false, count: 0 }
    if (!attached) return { found: true, match: false, connected: false }
    if (el.hidden || el.role !== want.role || el.name !== want.name)
      return { found: true, match: false, connected: true, shown: !el.hidden, role: el.role, name: el.name }
    if (mode === 'type')
      return { found: true, match: true, index, tag: 'input', type: 'text', textField: true }
    if (mode === 'scroll')
      return {
        found: true,
        match: true,
        index,
        scroll: { target: 'box', before: 0, after: 300, max: 2000, atEnd: false },
      }
    return { found: true, match: true, index, ...at, tag: 'button', type: '', role: el.role, name: el.name }
  }
  handle<T>(method: string, params: Record<string, unknown>): T {
    this.sent.push({ method, params })
    if (method === 'Page.getFrameTree')
      return { frameTree: { frame: { id: this.topFrameId, loaderId: this.loaderId } } } as unknown as T
    if (method === 'Page.createIsolatedWorld') {
      const ctx = this.nextCtx++
      this.ctxFrame.set(ctx, String(params.frameId ?? this.topFrameId))
      return { executionContextId: ctx } as unknown as T
    }
    if (method === 'Runtime.getProperties') {
      const w = this.walkObjects.get(String(params.objectId))
      if (!w) throw new Error('Could not find object with given id')
      return {
        result: [
          ...w.els.map((el, i) => ({
            name: String(i),
            value: { type: 'object', objectId: `node:${el.id}` },
          })),
          { name: 'length', value: { type: 'number', value: w.els.length } },
          { name: 'data', value: { type: 'string', value: w.data } },
        ],
      } as unknown as T
    }
    if (method === 'DOM.describeNode') {
      const id = Number(String(params.objectId).replace('node:', ''))
      return { node: { backendNodeId: id } } as unknown as T
    }
    if (method === 'DOM.resolveNode') {
      if (this.dead.has(Number(params.executionContextId)))
        throw new Error('Cannot find context with specified id')
      const id = Number(params.backendNodeId)
      if (!this.nodes.has(id)) throw new Error('No node with given id found')
      return { object: { objectId: `node:${id}` } } as unknown as T
    }
    if (method === 'Runtime.callFunctionOn') {
      if (this.dead.has(Number(params.executionContextId)))
        throw new Error('Cannot find context with specified id')
      const fn = String(params.functionDeclaration ?? '')
      const argv = ((params.arguments as { value?: unknown }[] | undefined) ?? []).map((a) => a.value)
      if (typeof params.objectId === 'string' && params.objectId.startsWith('node:')) {
        // PREP_FN with the bound node as `this`
        const n = this.nodes.get(Number(params.objectId.replace('node:', '')))
        const els = n ? this.liveOf(n.frameId).filter((e) => !e.hidden) : []
        const attached = !!n && this.liveOf(n.frameId).includes(n.el)
        const index = n ? els.indexOf(n.el) + 1 : 0
        return {
          result: {
            value: this.prep(
              n?.frameId ?? '',
              n?.el,
              attached,
              String(argv[0]),
              argv[2] as Record<string, unknown>,
              index,
            ),
          },
        } as unknown as T
      }
      const frameId = this.ctxFrame.get(Number(params.executionContextId)) ?? this.topFrameId
      if (fn.includes('maxChars')) {
        this.walks++
        // scope is the 4th argument the caller passes to FRAME_WALK_FN
        const scope = String(argv[3] ?? 'viewport')
        const w = this.frameWalk[frameId] ?? { text: this.fallbackSnapshot ?? '', frames: [] }
        const text = scope === 'viewport' && w.viewportText !== undefined ? w.viewportText : w.text
        const els = this.liveOf(frameId).filter((e) => !e.hidden)
        const data = JSON.stringify({
          text,
          frames: w.frames ?? [],
          above: scope === 'viewport' ? (w.above ?? 0) : 0,
          below: scope === 'viewport' ? (w.below ?? 0) : 0,
          meta: els.map((e) => [e.role, e.name, 1]),
        })
        const objectId = `walk:${this.nextObj++}`
        this.walkObjects.set(objectId, { data, els })
        return { result: { type: 'object', objectId } } as unknown as T
      }
      if (fn.includes('want.by')) {
        const mode = String(argv[0])
        const want = argv[2] as Record<string, unknown>
        const els = this.liveOf(frameId).filter((e) => !e.hidden)
        if (want.by === 'index') {
          const i = Number(want.index)
          return { result: { value: this.prep(frameId, els[i - 1], true, mode, want, i) } } as unknown as T
        }
        const all = els.filter((e) => e.role === want.role && e.name === want.name)
        if (all.length !== 1)
          return { result: { value: { found: false, count: all.length } } } as unknown as T
        const el = all[0] as FakeEl
        return {
          result: { value: this.prep(frameId, el, true, mode, want, els.indexOf(el) + 1) },
        } as unknown as T
      }
      if (fn.includes('scrollBy'))
        return {
          result: { value: { target: 'page', before: 0, after: 800, max: 2000, atEnd: false } },
        } as unknown as T
      return { result: {} } as unknown as T
    }
    return {} as T
  }
}

interface PageOpts {
  url: string
  title: string
  snapshot?: string
  screenshot?: string
  /** click/hover ref resolve result; set found:false to act as a stale ref */
  prep?: PrepFake
  /** Runtime.evaluate (the data-path fetch) result: whatever the in-page fetch expression would resolve to */
  fetchResult?: Record<string, unknown>
  /** The frame tree Page.getFrameTree returns (default: a lone top frame F<id>) */
  frameTree?: { frameTree: unknown }
  /** Per-frameId canned FRAME_WALK result (text + child boxes). Default: top frame → { text: snapshot } */
  frameWalk?: Record<string, FrameWalkFake>
  /** What the readiness probe sees (default: a complete page with text) */
  readiness?: { state: string; text: boolean }
  /** Page.navigate's errorText (a navigation that fails outright, e.g. no such host) */
  navError?: string
  /** Per-frameId canned click/type prep result */
  framePrep?: Record<string, PrepFake>
}

class FakePage implements CdpPageLike {
  readonly targetId: string
  readonly sessionId: string
  closed = false
  readonly sent: { method: string; params?: Record<string, unknown> }[] = []
  readonly navigated: string[] = []
  historyIndex = -1
  /** The last expression Runtime.evaluate was asked to run (the data-path fetch), for asserting how fetch runs */
  lastEvalExpr = ''
  /** Element count the cheap signature probe reads; bump it to simulate a real DOM change between snapshots */
  elementCount = 10
  /** Hash of the visible text the signature probe reads; change it to simulate a text-only change */
  textHash = 'h0'
  readonly session: FakeSession
  constructor(
    id: string,
    private readonly opts: PageOpts,
  ) {
    this.targetId = id
    this.sessionId = `S-${id}`
    this.session = new FakeSession(
      `F-${id}`,
      opts.frameWalk ?? {},
      opts.framePrep ?? {},
      opts.snapshot,
      opts.prep,
    )
  }
  async send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    this.sent.push({ method, params })
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') this.onClick?.(this)
    if (method === 'Page.getFrameTree')
      return (this.opts.frameTree ?? {
        frameTree: { frame: { id: `F-${this.targetId}`, loaderId: this.session.loaderId } },
      }) as unknown as T
    if (method === 'Page.printToPDF') return { data: FAKE_PDF } as unknown as T
    if (method === 'Page.navigate') {
      this.navigated.push(String(params.url))
      this.historyIndex = this.navigated.length - 1
      return (this.opts.navError ? { errorText: this.opts.navError } : { loaderId: 'L' }) as unknown as T
    }
    if (method === 'Page.getNavigationHistory')
      return {
        currentIndex: this.historyIndex,
        entries: this.navigated.map((url, id) => ({ id, url })),
      } as unknown as T
    if (method === 'Page.navigateToHistoryEntry') {
      this.historyIndex = Number(params.entryId)
      return {} as T
    }
    if (method === 'Page.captureScreenshot')
      return { data: this.opts.screenshot ?? 'JPEGDATA' } as unknown as T
    if (method === 'Runtime.evaluate') {
      // The data-path fetch runs here (main world). Return the canned in-page shape; no real JS runs.
      this.lastEvalExpr = String(params.expression ?? '')
      return { result: { value: this.opts.fetchResult ?? {} } } as unknown as T
    }
    if (method === 'Runtime.callFunctionOn') {
      // Dool2's small probes (readiness, url/title, signature, viewport) run in its isolated world like the walks do.
      // They carry no walk helpers, so tell them apart from the DOM walks/ref resolvers by that.
      const fn = String(params.functionDeclaration ?? '')
      if (!fn.includes('function roleOf') && !fn.includes('scrollBy')) {
        this.session.handle(method, params) // still recorded, and the context must exist
        return { result: { value: this.probe(fn) } } as unknown as T
      }
    }
    if (
      method === 'Page.createIsolatedWorld' ||
      method === 'Runtime.callFunctionOn' ||
      method === 'Runtime.getProperties' ||
      method === 'DOM.describeNode' ||
      method === 'DOM.resolveNode'
    )
      return this.session.handle<T>(method, params)
    return {} as T
  }
  /** Answers an isolated-world probe the caller makes (no real JS runs) */
  private probe(fn: string): unknown {
    if (fn.includes('__dool2Seen')) return this.seen.splice(0)
    if (fn.includes('readyState')) return this.opts.readiness ?? { state: 'complete', text: true }
    if (fn.includes('innerWidth')) return { w: 1000, h: 800 }
    if (fn.includes('getElementsByTagName'))
      return { u: this.opts.url, n: this.elementCount, h: this.textHash }
    if (fn.includes('location.href')) return { url: this.opts.url, title: this.opts.title }
    return undefined
  }
  /** Runs on every click (mousePressed) — a test makes the page react: emit events, change its text */
  onClick?: (page: FakePage) => void
  /** What the page hooks saw since the last read (print, location, …); read and cleared by the SEEN probe */
  seen: string[] = []
  /** The page's main world is used only by the data-path fetch (Runtime.evaluate); this counts any other use */
  mainWorldEvals = 0
  /** DOM walks run on this page's session (the cache test asserts the walk ran exactly once) */
  get walkCount(): number {
    return this.session.walks
  }
  async navigate(url: string): Promise<unknown> {
    this.navigated.push(url)
    return {}
  }
  async evaluate<T = unknown>(): Promise<T> {
    this.mainWorldEvals++
    return undefined as unknown as T
  }
  async close(): Promise<unknown> {
    this.closed = true
    return {}
  }
}

class FakeBrowser implements CdpBrowserLike {
  running = true
  private exit: () => void = () => {}
  readonly exited = new Promise<void>((r) => {
    this.exit = r
  })
  /** The browser process goes away by itself (the idle close, or a crash) */
  die(): void {
    this.running = false
    this.exit()
  }
  readonly pages: FakePage[] = []
  /** sessionId → a fake cross-origin child-frame session, routed through send() */
  readonly childSessions = new Map<string, FakeSession>()
  private n = 0
  private listeners: ((m: string, p: Record<string, unknown>, s?: string) => void)[] = []
  constructor(private readonly make: (i: number) => FakePage) {}
  async openPage(): Promise<CdpPageLike> {
    const p = this.make(this.n++)
    this.pages.push(p)
    return p
  }
  async close(): Promise<void> {
    this.running = false
  }
  onEvent(fn: (m: string, p: Record<string, unknown>, s?: string) => void): () => void {
    this.listeners.push(fn)
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn)
    }
  }
  emit(method: string, params: Record<string, unknown>, sessionId?: string): void {
    for (const l of this.listeners) l(method, params, sessionId)
  }
  /** Register a cross-origin child frame session that send(..., sessionId) will drive */
  addChildSession(sessionId: string, session: FakeSession): void {
    this.childSessions.set(sessionId, session)
  }
  /** Browser-wide send targeted at a flat session — a cross-origin child frame's own session here */
  /** Browser-level commands (no session), in order */
  readonly browserSent: { method: string; params?: Record<string, unknown> }[] = []
  /** Popup pages attached through Target.attachToTarget, by their session */
  readonly attached = new Map<string, FakePage>()
  async send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    if (sessionId) {
      const child = this.childSessions.get(sessionId)
      if (child) return child.handle<T>(method, params)
      const popup = this.attached.get(sessionId)
      if (popup) return popup.send<T>(method, params)
      return {} as T
    }
    this.browserSent.push({ method, params })
    if (method === 'Target.attachToTarget') {
      const p = new FakePage(String(params.targetId), { url: 'https://pay.test/popup', title: 'popup' })
      this.pages.push(p)
      this.attached.set(p.sessionId, p)
      return { sessionId: p.sessionId } as unknown as T
    }
    if (method === 'Browser.getWindowForTarget') return { windowId: 77 } as unknown as T
    return {} as T
  }
}

function caller(make: (i: number) => FakePage) {
  const browser = new FakeBrowser(make)
  const c = new CdpBrowserCaller({ dataDir: '/tmp/dool2-test', launch: async () => browser })
  return { c, browser }
}

/** The Input.dispatchMouseEvent types a page saw, in order */
function mouseTypes(page: FakePage): string[] {
  return page.sent.filter((s) => s.method === 'Input.dispatchMouseEvent').map((s) => String(s.params?.type))
}

describe('CdpBrowserCaller', () => {
  it('open assigns incrementing tab ids and navigates', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: `https://example.com/${i}`, title: `Page ${i}` }),
    )
    const a = (await c.call('open', { url: 'https://example.com/0' })) as { tabId: number }
    const b = (await c.call('open', { url: 'https://example.com/1' })) as { tabId: number }
    expect(a.tabId).toBe(1)
    expect(b.tabId).toBe(2)
    expect(browser.pages[0]?.navigated).toEqual(['https://example.com/0'])
    expect(browser.pages[1]?.navigated).toEqual(['https://example.com/1'])
  })

  it('snapshot returns the extension shape and emits marks parseRefs matches', async () => {
    const { c } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://shop.test/', title: '두리 쇼핑', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId, maxChars: 40_000 })) as {
      tabId: number
      url: string
      title: string
      text: string
      truncated: boolean
      captcha: boolean
    }
    expect(snap.tabId).toBe(tabId)
    expect(snap.url).toBe('https://shop.test/')
    expect(snap.title).toBe('두리 쇼핑')
    expect(snap.captcha).toBe(false)
    expect(snap.truncated).toBe(false)
    const refs = parseRefs(snap.text)
    expect(refs.get('e1')).toEqual({ role: '검색칸', name: '검색어' })
    expect(refs.get('e2')).toEqual({ role: '버튼', name: '검색' })
    expect(refs.get('e3')).toEqual({ role: '체크박스', name: '동의' })
    expect(refs.get('e4')).toEqual({ role: '링크', name: '자세히' })
  })

  it('snapshot truncates to maxChars and flags it', async () => {
    const long = `${'x'.repeat(50)} [e1 버튼 "ok"]`
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', snapshot: long }))
    const { tabId } = (await c.call('open', { url: 'https://a.test/' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId, maxChars: 10 })) as { text: string; truncated: boolean }
    expect(snap.text.length).toBe(10)
    expect(snap.truncated).toBe(true)
  })

  it('snapshot uses an isolated world (no Runtime.enable on the page)', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://a.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    const methods = browser.pages[0]?.sent.map((s) => s.method) ?? []
    expect(methods).toContain('Page.createIsolatedWorld')
    expect(methods).toContain('Runtime.callFunctionOn')
    expect(methods).not.toContain('Runtime.enable')
  })

  it('screenshot returns jpeg data with url and title', async () => {
    const { c } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://p.test/', title: 'Pic', screenshot: 'BASE64JPEG' }),
    )
    const { tabId } = (await c.call('open', { url: 'https://p.test/' })) as { tabId: number }
    const shot = (await c.call('screenshot', { tabId })) as {
      data: string
      mime: string
      url: string
      title: string
    }
    expect(shot).toEqual({ data: 'BASE64JPEG', mime: 'image/jpeg', url: 'https://p.test/', title: 'Pic' })
  })

  it('tabs lists open tabs with an active flag', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: `https://t.test/${i}`, title: `T${i}` }))
    await c.call('open', { url: 'https://t.test/0' })
    const second = (await c.call('open', { url: 'https://t.test/1' })) as { tabId: number }
    const list = (await c.call('tabs')) as {
      tabs: { tabId: number; url: string; title: string; active: boolean }[]
    }
    expect(list.tabs.map((t) => t.tabId)).toEqual([1, 2])
    expect(list.tabs.find((t) => t.tabId === second.tabId)?.active).toBe(true)
    expect(list.tabs.find((t) => t.tabId === 1)?.active).toBe(false)
  })

  it('a background open leaves the active tab where it was (a sub-agent tab)', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: `https://t.test/${i}`, title: `T${i}` }))
    const first = (await c.call('open', { url: 'https://t.test/0' })) as { tabId: number }
    const bg = (await c.call('open', { url: 'https://t.test/1', background: true })) as { tabId: number }
    const list = (await c.call('tabs')) as { tabs: { tabId: number; active: boolean }[] }
    expect(list.tabs.find((t) => t.tabId === first.tabId)?.active).toBe(true)
    expect(list.tabs.find((t) => t.tabId === bg.tabId)?.active).toBe(false)
  })

  it('focus is a no-op that returns an empty object', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://f.test/', title: 'f' }))
    const { tabId } = (await c.call('open', { url: 'https://f.test/' })) as { tabId: number }
    expect(await c.call('focus', { tabId })).toEqual({})
  })

  it('close removes the tab from the registry', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://c.test/', title: 'c' }))
    const { tabId } = (await c.call('open', { url: 'https://c.test/' })) as { tabId: number }
    await c.call('close', { tabId })
    expect(browser.pages[0]?.closed).toBe(true)
    await expect(c.call('snapshot', { tabId })).rejects.toThrow(/No tab/)
  })

  it('click resolves a ref and dispatches a real left click in order', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    await c.call('click', { tabId, ref: 'e2' })
    const page = browser.pages[0] as FakePage
    expect(mouseTypes(page)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
    const pressed = page.sent.find((s) => s.params?.type === 'mousePressed')
    expect(pressed?.params).toMatchObject({ button: 'left', x: 100, y: 200 })
  })

  it('point click maps 0-1000 coords onto the viewport', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x' }))
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await c.call('click', { tabId, at: { x: 500, y: 250 } })
    const page = browser.pages[0] as FakePage
    const pressed = page.sent.find((s) => s.params?.type === 'mousePressed')
    // viewport 1000x800 → (500/1000*1000, 250/1000*800) = (500, 200)
    expect(pressed?.params).toMatchObject({ x: 500, y: 200 })
  })

  it('remote input maps a tap ratio, text, a key and a scroll onto the tab', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x' }))
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    await c.call('remote', { tabId, action: 'tap', x: 0.5, y: 0.25 })
    // viewport 1000x800 → (0.5*1000, 0.25*800)
    expect(page.sent.find((s) => s.params?.type === 'mousePressed')?.params).toMatchObject({ x: 500, y: 200 })
    await c.call('remote', { tabId, action: 'text', text: 'abc' })
    expect(page.sent.find((s) => s.method === 'Input.insertText')?.params).toEqual({ text: 'abc' })
    await c.call('remote', { tabId, action: 'key', key: 'Enter' })
    expect(page.sent.some((s) => s.method === 'Input.dispatchKeyEvent' && s.params?.key === 'Enter')).toBe(
      true,
    )
    await c.call('remote', { tabId, action: 'scroll', dy: 1 })
    expect(page.sent.find((s) => s.params?.type === 'mouseWheel')?.params).toMatchObject({ deltaY: 640 })
    await expect(c.call('remote', { tabId, action: 'tap', x: 2, y: 0 })).rejects.toThrow(/0 to 1/)
    await expect(c.call('remote', { tabId, action: 'drag' })).rejects.toThrow(/tap, text, key or scroll/)
    await expect(c.call('remote', { tabId: 999, action: 'tap', x: 0, y: 0 })).rejects.toThrow(/No tab/)
  })

  it('click on a ref that is not from the last snapshot throws asking for a snapshot', async () => {
    const { c } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await expect(c.call('click', { tabId, ref: 'e2' })).rejects.toThrow(/take a snapshot/)
    await c.call('snapshot', { tabId })
    await expect(c.call('click', { tabId, ref: 'e9' })).rejects.toThrow(/not a ref from the last snapshot/)
  })

  it('type inserts the text and submit presses Enter', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    await c.call('type', { tabId, ref: 'e1', text: 'hello', submit: true })
    const page = browser.pages[0] as FakePage
    const insert = page.sent.find((s) => s.method === 'Input.insertText')
    expect(insert?.params).toEqual({ text: 'hello' })
    const enterDown = page.sent.find(
      (s) =>
        s.method === 'Input.dispatchKeyEvent' && s.params?.type === 'keyDown' && s.params?.key === 'Enter',
    )
    expect(enterDown).toBeTruthy()
  })

  it('press maps named keys to their virtual key code', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x' }))
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await c.call('press', { tabId, key: 'Escape' })
    const page = browser.pages[0] as FakePage
    const down = page.sent.find((s) => s.method === 'Input.dispatchKeyEvent' && s.params?.type === 'keyDown')
    expect(down?.params).toMatchObject({ key: 'Escape', windowsVirtualKeyCode: 27 })
  })

  it('press rejects a key it does not know', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x' }))
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    await expect(c.call('press', { tabId, key: 'F13Weird' })).rejects.toThrow(/does not know the key/)
  })

  it('scroll returns the page scroll numbers', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://x.test/', title: 'x' }))
    const { tabId } = (await c.call('open', { url: 'https://x.test/' })) as { tabId: number }
    const r = (await c.call('scroll', { tabId, direction: 'down' })) as {
      scroll: { target: string; before: number; after: number; max: number; atEnd: boolean }
    }
    expect(r.scroll).toEqual({ target: 'page', before: 0, after: 800, max: 2000, atEnd: false })
  })

  it('navigate moves the tab to the url', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://y.test/', title: 'y' }))
    const { tabId } = (await c.call('open', { url: 'https://y.test/' })) as { tabId: number }
    await c.call('navigate', { tabId, url: 'https://y.test/next' })
    expect(browser.pages[0]?.navigated).toContain('https://y.test/next')
  })

  it('pdf prints to PDF and returns bytes and a page count', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://d.test/', title: 'doc' }))
    const { tabId } = (await c.call('open', { url: 'https://d.test/' })) as { tabId: number }
    const r = (await c.call('pdf', { tabId })) as { data: string; pages: number }
    expect(browser.pages[0]?.sent.some((s) => s.method === 'Page.printToPDF')).toBe(true)
    expect(Buffer.from(r.data, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(r.pages).toBe(2)
  })

  it('auto-dismisses a javascript dialog and reports it on the next snapshot', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://dlg.test/', title: 'dlg', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://dlg.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    browser.emit(
      'Page.javascriptDialogOpening',
      { type: 'confirm', message: 'Proceed?', url: 'https://dlg.test/' },
      page.sessionId,
    )
    // The dialog was closed (cancelled) so the page does not hang
    const handled = page.sent.find((s) => s.method === 'Page.handleJavaScriptDialog')
    expect(handled?.params).toEqual({ accept: false })
    const snap = (await c.call('snapshot', { tabId })) as { dialogNotes?: { message: string }[] }
    expect(snap.dialogNotes?.[0]?.message).toBe('Proceed?')
    // Reported once, then cleared
    const again = (await c.call('snapshot', { tabId })) as { dialogNotes?: unknown[] }
    expect(again.dialogNotes).toBeUndefined()
  })

  it('fetch runs window.fetch in the page with method/headers/body and credentials:include', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          fetchResult: {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: 'https://shop.test/api',
            headers: {},
            body: 'hi',
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    await c.call('fetch', {
      tabId,
      url: 'https://shop.test/api',
      method: 'POST',
      headers: { 'x-test': '1' },
      body: '{"q":"hello"}',
    })
    const page = browser.pages[0] as FakePage
    // It used Runtime.evaluate (the page's main world), not an isolated world
    const methods = page.sent.map((s) => s.method)
    expect(methods).toContain('Runtime.evaluate')
    const evalCall = page.sent.find((s) => s.method === 'Runtime.evaluate')
    expect(evalCall?.params).toMatchObject({ returnByValue: true, awaitPromise: true })
    // The expression carries the request as the site's own fetch, with the session riding along
    expect(page.lastEvalExpr).toContain('fetch(')
    expect(page.lastEvalExpr).toContain('"credentials":"include"')
    expect(page.lastEvalExpr).toContain('"method":"POST"')
    expect(page.lastEvalExpr).toContain('"x-test":"1"')
    expect(page.lastEvalExpr).toContain('{\\"q\\":\\"hello\\"}')
    expect(page.lastEvalExpr).toContain('https://shop.test/api')
  })

  it('fetch returns ok/status/body from the page', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          fetchResult: {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: 'https://shop.test/api',
            headers: {},
            body: 'plain text',
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const r = (await c.call('fetch', { tabId, url: 'https://shop.test/api' })) as {
      ok: boolean
      status: number
      body: string
      truncated: boolean
      json?: unknown
    }
    expect(r.ok).toBe(true)
    expect(r.status).toBe(200)
    expect(r.body).toBe('plain text')
    expect(r.truncated).toBe(false)
    expect(r.json).toBeUndefined()
  })

  it('fetch parses json when the content-type is JSON', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          fetchResult: {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: 'https://shop.test/api/orders',
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: '{"orders":[1,2,3]}',
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const r = (await c.call('fetch', { tabId, url: '/api/orders' })) as { json?: { orders: number[] } }
    expect(r.json).toEqual({ orders: [1, 2, 3] })
  })

  it('fetch on a non-2xx returns ok:false with the status', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          // in-page res.ok is false for 500; the caller passes it through
          fetchResult: {
            ok: false,
            status: 500,
            statusText: 'Internal Server Error',
            url: 'https://shop.test/api',
            headers: {},
            body: 'boom',
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const r = (await c.call('fetch', { tabId, url: 'https://shop.test/api' })) as {
      ok: boolean
      status: number
    }
    expect(r.ok).toBe(false)
    expect(r.status).toBe(500)
  })

  it('fetch caps a body over maxBytes and flags it truncated (and skips json on a cut body)', async () => {
    const big = 'x'.repeat(5000)
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          fetchResult: {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: 'https://shop.test/api',
            headers: { 'content-type': 'application/json' },
            body: big,
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const r = (await c.call('fetch', { tabId, url: 'https://shop.test/api', maxBytes: 100 })) as {
      body: string
      truncated: boolean
      json?: unknown
    }
    expect(r.body.length).toBe(100)
    expect(r.truncated).toBe(true)
    expect(r.json).toBeUndefined()
  })

  it('fetch resolves a relative url against the page origin (window.fetch resolves it in the page)', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/account',
          title: 'shop',
          // the page resolved /api/me against its origin; the caller reports whatever res.url the page returned
          fetchResult: {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: 'https://shop.test/api/me',
            headers: {},
            body: 'me',
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/account' })) as { tabId: number }
    const r = (await c.call('fetch', { tabId, url: '/api/me' })) as { url: string }
    // The raw relative url is handed to window.fetch, which resolves it against the document origin
    expect((browser.pages[0] as FakePage).lastEvalExpr).toContain('"/api/me"')
    expect(r.url).toBe('https://shop.test/api/me')
  })

  it('fetch on an unknown tab throws', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://shop.test/', title: 'shop' }))
    await expect(c.call('fetch', { tabId: 999, url: 'https://shop.test/api' })).rejects.toThrow(/No tab/)
  })

  it('fetch surfaces an in-page failure as a clear error', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://shop.test/',
          title: 'shop',
          fetchResult: { __fetchError: 'Failed to fetch' },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    await expect(c.call('fetch', { tabId, url: 'https://shop.test/api' })).rejects.toThrow(/Failed to fetch/)
  })

  it('screencast start enables Page.startScreencast and delivers ACKed frames to a subscriber', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://cast.test/', title: 'cast' }))
    const { tabId } = (await c.call('open', { url: 'https://cast.test/' })) as { tabId: number }
    const frames: { data: string; mime: string }[] = []
    c.onScreencastFrame(tabId, (f) => frames.push(f))
    const r = (await c.call('screencast', { tabId, action: 'start' })) as { started: boolean }
    expect(r.started).toBe(true)
    const page = browser.pages[0] as FakePage
    expect(page.sent.some((s) => s.method === 'Page.startScreencast')).toBe(true)
    browser.emit('Page.screencastFrame', { data: 'FRAME1', sessionId: 11 }, page.sessionId)
    // The frame was delivered as a base64 jpeg, and ACKed so Chromium keeps sending.
    expect(frames).toEqual([{ data: 'FRAME1', mime: 'image/jpeg' }])
    const ack = page.sent.find((s) => s.method === 'Page.screencastFrameAck')
    expect(ack?.params).toEqual({ sessionId: 11 })
  })

  it('screencast stop sends Page.stopScreencast and stops delivering frames', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://cast.test/', title: 'cast' }))
    const { tabId } = (await c.call('open', { url: 'https://cast.test/' })) as { tabId: number }
    const frames: unknown[] = []
    c.onScreencastFrame(tabId, (f) => frames.push(f))
    await c.call('screencast', { tabId, action: 'start' })
    const page = browser.pages[0] as FakePage
    browser.emit('Page.screencastFrame', { data: 'F1', sessionId: 1 }, page.sessionId)
    const stop = (await c.call('screencast', { tabId, action: 'stop' })) as { stopped: boolean }
    expect(stop.stopped).toBe(true)
    expect(page.sent.some((s) => s.method === 'Page.stopScreencast')).toBe(true)
    // A frame arriving after stop is ignored (the tab's throttle state was cleared).
    browser.emit('Page.screencastFrame', { data: 'F2', sessionId: 2 }, page.sessionId)
    expect(frames).toHaveLength(1)
  })

  it('screencast throttles delivery to every everyNthFrame-th frame but ACKs them all', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://cast.test/', title: 'cast' }))
    const { tabId } = (await c.call('open', { url: 'https://cast.test/' })) as { tabId: number }
    const frames: { data: string }[] = []
    c.onScreencastFrame(tabId, (f) => frames.push(f))
    await c.call('screencast', { tabId, action: 'start', everyNthFrame: 2 })
    const page = browser.pages[0] as FakePage
    for (let i = 1; i <= 4; i++)
      browser.emit('Page.screencastFrame', { data: `F${i}`, sessionId: i }, page.sessionId)
    // Every 2nd frame is delivered (F2, F4); the dropped ones are still ACKed so the stream never stalls.
    expect(frames.map((f) => f.data)).toEqual(['F2', 'F4'])
    expect(page.sent.filter((s) => s.method === 'Page.screencastFrameAck')).toHaveLength(4)
  })

  it('screencast on an unknown tab throws (owner-scoped)', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://cast.test/', title: 'cast' }))
    await expect(c.call('screencast', { tabId: 999, action: 'start' })).rejects.toThrow(/No tab/)
  })

  it('throws a clear error naming an unsupported command', async () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://u.test/', title: 'u' }))
    await expect(c.call('fill', { tabId: 1, ref: 'e1', value: 'x' })).rejects.toThrow(/fill/)
  })

  it('status reports connected so the daemon treats the browser as present', () => {
    const { c } = caller((i) => new FakePage(`T${i}`, { url: 'https://s.test/', title: 's' }))
    expect(c.status.connected).toBe(true)
  })

  it('a top-level-only page carries no frame marks and the tab keeps no frame map', async () => {
    const { c } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://plain.test/', title: 'plain', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://plain.test/' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId })) as { text: string }
    expect(snap.text).toBe(SNAP_TEXT)
    expect(snap.text).not.toContain('[frame')
    // No frame ref can be resolved, since the page had none
    await expect(c.call('click', { tabId, ref: 'f1e1' })).rejects.toThrow(/read the page again/)
  })
})

// A page whose top document (TOP) holds a same-process child frame (KID). The top's FRAME_WALK reports the child's box
// so the caller can offset and keep it; the child is walked on the page session (no cross-origin session needed).
function sameOriginFramePage(id: string): FakePage {
  return new FakePage(id, {
    url: 'https://bank.test/login',
    title: '로그인',
    frameTree: { frameTree: { frame: { id: 'TOP' }, childFrames: [{ frame: { id: 'KID' } }] } },
    frameWalk: {
      TOP: { text: '간편인증 [e1 버튼 "열기"]', frames: [{ x: 50, y: 60, w: 300, h: 200, visible: true }] },
      KID: { text: '[f1e1 입력칸 "아이디"] [f1e2 비밀번호칸]', frames: [] },
    },
    framePrep: { KID: { found: true, x: 10, y: 20, w: 40, h: 16 } },
  })
}

describe('CdpBrowserCaller frames', () => {
  it('snapshot walks a same-origin child frame and emits frame-qualified refs', async () => {
    const { c } = caller((i) => sameOriginFramePage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://bank.test/login' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId })) as { text: string }
    expect(snap.text).toContain('[frame f1]')
    const refs = parseRefs(snap.text)
    expect(refs.get('e1')).toEqual({ role: '버튼', name: '열기' }) // top document, unchanged
    expect(refs.get('f1e1')).toEqual({ role: '입력칸', name: '아이디' }) // inside the frame
    expect(refs.get('f1e2')?.role).toBe('비밀번호칸')
  })

  it('click on a frame ref resolves to the frame and dispatches at offset coordinates', async () => {
    const { c, browser } = caller((i) => sameOriginFramePage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://bank.test/login' })) as { tabId: number }
    await c.call('snapshot', { tabId }) // builds the frame map
    await c.call('click', { tabId, ref: 'f1e1' })
    const page = browser.pages[0] as FakePage
    const pressed = page.sent.find((s) => s.params?.type === 'mousePressed')
    // frame box (50,60) + element centre (10,20) → absolute top-level point (60,80), dispatched on the page session
    expect(pressed?.params).toMatchObject({ x: 60, y: 80, button: 'left' })
  })

  it('type into a field inside a frame inserts the text after focusing it in that frame', async () => {
    const { c, browser } = caller((i) => sameOriginFramePage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://bank.test/login' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    await c.call('type', { tabId, ref: 'f1e2', text: 'secret-id' })
    const page = browser.pages[0] as FakePage
    const insert = page.sent.find((s) => s.method === 'Input.insertText')
    expect(insert?.params).toEqual({ text: 'secret-id' })
  })

  it('a frame-qualified ref that is not from the last snapshot errors cleanly', async () => {
    const { c } = caller((i) => sameOriginFramePage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://bank.test/login' })) as { tabId: number }
    await c.call('snapshot', { tabId }) // only f1 exists
    await expect(c.call('click', { tabId, ref: 'f9e1' })).rejects.toThrow(/read the page again/)
  })

  it('walks a cross-origin (OOPIF) child frame on its own auto-attached session and offsets its clicks', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://pay.test/checkout',
          title: '결제',
          frameTree: { frameTree: { frame: { id: 'TOP' }, childFrames: [{ frame: { id: 'OOPIF' } }] } },
          frameWalk: {
            TOP: {
              text: '결제창 [e1 버튼 "닫기"]',
              frames: [{ x: 100, y: 120, w: 400, h: 300, visible: true }],
            },
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://pay.test/checkout' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    // The cross-origin frame attaches with its own session; register a fake for it and tell the caller it arrived.
    const child = new FakeSession(
      'OOPIF',
      { OOPIF: { text: '[f1e1 버튼 "결제하기"]', frames: [] } },
      { OOPIF: { found: true, x: 30, y: 40, w: 80, h: 24 } },
    )
    browser.addChildSession('CS1', child)
    browser.emit(
      'Target.attachedToTarget',
      { sessionId: 'CS1', targetInfo: { targetId: 'OOPIF', type: 'iframe' } },
      page.sessionId,
    )
    const snap = (await c.call('snapshot', { tabId })) as { text: string }
    // The frame's element shows up, walked in the child session (setAutoAttach → child sessionId → walk in it)
    expect(snap.text).toContain('[frame f1]')
    expect(parseRefs(snap.text).get('f1e1')).toEqual({ role: '버튼', name: '결제하기' })
    expect(child.sent.some((s) => s.method === 'Page.createIsolatedWorld')).toBe(true)
    // A click on the OOPIF ref resolves through the child session and lands at frame offset + element centre
    await c.call('click', { tabId, ref: 'f1e1' })
    const pressed = page.sent.find((s) => s.params?.type === 'mousePressed')
    expect(pressed?.params).toMatchObject({ x: 130, y: 160, button: 'left' })
  })

  it('skips a tiny or hidden child frame (ad-slot guard)', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://ads.test/',
          title: 'ads',
          frameTree: {
            frameTree: {
              frame: { id: 'TOP' },
              childFrames: [{ frame: { id: 'AD' } }, { frame: { id: 'REAL' } }],
            },
          },
          frameWalk: {
            TOP: {
              text: '본문 [e1 링크 "더보기"]',
              frames: [
                { x: 0, y: 0, w: 1, h: 1, visible: true }, // 1×1 beacon → skipped
                { x: 0, y: 300, w: 320, h: 240, visible: true }, // real content frame
              ],
            },
            REAL: { text: '[f2e1 버튼 "구매"]', frames: [] },
            AD: { text: '[f1e1 링크 "광고"]', frames: [] },
          },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://ads.test/' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId })) as { text: string }
    const refs = parseRefs(snap.text)
    expect(refs.has('f1e1')).toBe(false) // the 1×1 ad frame was not walked
    expect(refs.get('f2e1')).toEqual({ role: '버튼', name: '구매' }) // the real frame still is
  })
})

describe('CdpBrowserCaller fast snapshots', () => {
  // A page whose top document holds three buttons; only the middle one is in the viewport, one is above and one below.
  function scrolledPage(id: string): FakePage {
    return new FakePage(id, {
      url: 'https://long.test/',
      title: 'long',
      frameWalk: {
        'F-T0': {
          text: '[e1 버튼 "맨위"] [e2 버튼 "가운데"] [e3 버튼 "맨아래"]',
          viewportText: '[e2 버튼 "가운데"]',
          above: 1,
          below: 1,
        },
      },
    })
  }

  it('defaults to the viewport, listing only in-view marks with a "+N more" note', async () => {
    const { c } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId })) as { text: string; scope: string }
    expect(snap.scope).toBe('viewport')
    const refs = parseRefs(snap.text)
    expect(refs.has('e2')).toBe(true) // the in-view mark is listed
    expect(refs.has('e1')).toBe(false) // above the fold — not listed
    expect(refs.has('e3')).toBe(false) // below the fold — not listed
    expect(snap.text).toContain('+1 more below, +1 more above — scroll or snapshot full')
  })

  it('scope:"full" lists every mark with no note, and a ref keeps the same eN across scopes', async () => {
    const { c } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    const vp = (await c.call('snapshot', { tabId, scope: 'viewport' })) as { text: string }
    const full = (await c.call('snapshot', { tabId, scope: 'full' })) as { text: string; scope: string }
    expect(full.scope).toBe('full')
    const refs = parseRefs(full.text)
    expect(refs.get('e1')).toEqual({ role: '버튼', name: '맨위' })
    expect(refs.get('e2')).toEqual({ role: '버튼', name: '가운데' })
    expect(refs.get('e3')).toEqual({ role: '버튼', name: '맨아래' })
    expect(full.text).not.toContain('more below')
    // e2 is byte-for-byte the same mark whether listed in the viewport or the full document (stable ref)
    expect(vp.text).toContain('[e2 버튼 "가운데"]')
    expect(full.text).toContain('[e2 버튼 "가운데"]')
  })

  it('a ref from a full snapshot still resolves for click after a later viewport snapshot', async () => {
    const { c, browser } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId, scope: 'full' }) // e1..e3 assigned
    await c.call('snapshot', { tabId, scope: 'viewport' }) // lists only e2
    // e1 (above the fold, not in the viewport list) still clicks — findNth counts it the same way
    await c.call('click', { tabId, ref: 'e1' })
    expect(mouseTypes(browser.pages[0] as FakePage)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
  })

  // A page whose walk text the test mutates between snapshots (shared by reference), to drive diff/cache behaviour.
  // The frame id is `F-T${i}`, so the shared walk map is keyed `F-T0`.
  function mutablePage(shared: Record<string, FrameWalkFake>) {
    return (i: number) => new FakePage(`T${i}`, { url: 'https://app.test/', title: 'app', frameWalk: shared })
  }

  it('mode:"auto" returns a compact diff naming the changed ref when the page barely changed', async () => {
    const shared: Record<string, FrameWalkFake> = { 'F-T0': { text: '[e1 버튼 "열기"] [e2 링크 "홈"]' } }
    const { c, browser } = caller(mutablePage(shared))
    const { tabId } = (await c.call('open', { url: 'https://app.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId }) // baseline (full list, no prior snapshot)
    // One mark changes; bump the element count so the signature moves and the cache re-walks
    shared['F-T0']!.text = '[e1 버튼 "닫기"] [e2 링크 "홈"]'
    ;(browser.pages[0] as FakePage).elementCount++
    const snap = (await c.call('snapshot', { tabId })) as { text: string; mode: string }
    expect(snap.mode).toBe('diff')
    expect(snap.text).toContain('changed')
    expect(snap.text).toContain('[e1 버튼 "닫기"]') // the changed mark, byte-identical
    expect(snap.text).not.toContain('홈') // the unchanged mark is not repeated
  })

  it('mode:"auto" returns the full list and says so when the page changed a lot', async () => {
    const shared: Record<string, FrameWalkFake> = { 'F-T0': { text: '[e1 버튼 "a"]' } }
    const { c, browser } = caller(mutablePage(shared))
    const { tabId } = (await c.call('open', { url: 'https://app.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId }) // baseline with one mark
    // Ten new marks replace it — well past DIFF_THRESHOLD
    shared['F-T0']!.text = Array.from({ length: 10 }, (_, i) => `[e${i + 1} 버튼 "b${i}"]`).join(' ')
    ;(browser.pages[0] as FakePage).elementCount++
    const snap = (await c.call('snapshot', { tabId })) as { text: string; mode: string }
    expect(snap.mode).toBe('full')
    expect(snap.text).toContain('changed a lot')
    expect(parseRefs(snap.text).size).toBe(10) // the whole list is there
  })

  it('mode:"diff" forces a diff even when the change is large; mode:"full" forces the whole list', async () => {
    const shared: Record<string, FrameWalkFake> = { 'F-T0': { text: '[e1 버튼 "a"]' } }
    const { c, browser } = caller(mutablePage(shared))
    const { tabId } = (await c.call('open', { url: 'https://app.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    shared['F-T0']!.text = Array.from({ length: 10 }, (_, i) => `[e${i + 1} 버튼 "b${i}"]`).join(' ')
    ;(browser.pages[0] as FakePage).elementCount++
    const forcedDiff = (await c.call('snapshot', { tabId, mode: 'diff' })) as { text: string; mode: string }
    expect(forcedDiff.mode).toBe('diff')
    expect(forcedDiff.text).toContain('(diff)')
    // Force a full list back, even though nothing changed since the diff above
    const forcedFull = (await c.call('snapshot', { tabId, mode: 'full' })) as { text: string; mode: string }
    expect(forcedFull.mode).toBe('full')
    expect(parseRefs(forcedFull.text).size).toBe(10)
  })

  it('caches an unchanged page: same refs, flagged cached, and no second DOM walk', async () => {
    const { c, browser } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    const first = (await c.call('snapshot', { tabId })) as { text: string; cached?: boolean }
    expect(first.cached).toBeFalsy()
    expect(page.walkCount).toBe(1)
    const second = (await c.call('snapshot', { tabId })) as { text: string; cached?: boolean }
    expect(second.cached).toBe(true)
    expect(second.text).toBe(first.text) // identical refs, straight from the cache
    expect(page.walkCount).toBe(1) // no re-walk
  })

  it('invalidates the cache after an acting call and on a real DOM change', async () => {
    const { c, browser } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    await c.call('snapshot', { tabId }) // walk 1
    await c.call('click', { tabId, ref: 'e2' }) // acting call → cache dirty
    const afterClick = (await c.call('snapshot', { tabId })) as { cached?: boolean }
    expect(afterClick.cached).toBeFalsy()
    expect(page.walkCount).toBe(2) // re-walked
    // Now no acting call, but the DOM changes under us (element count moves) → signature differs → re-walk
    page.elementCount++
    const afterDomChange = (await c.call('snapshot', { tabId })) as { cached?: boolean }
    expect(afterDomChange.cached).toBeFalsy()
    expect(page.walkCount).toBe(3)
  })

  it('a forced full snapshot ignores the cache and always re-walks', async () => {
    const { c, browser } = caller((i) => scrolledPage(`T${i}`))
    const { tabId } = (await c.call('open', { url: 'https://long.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    await c.call('snapshot', { tabId }) // walk 1
    const cached = (await c.call('snapshot', { tabId })) as { cached?: boolean }
    expect(cached.cached).toBe(true)
    expect(page.walkCount).toBe(1)
    const forced = (await c.call('snapshot', { tabId, mode: 'full' })) as { cached?: boolean }
    expect(forced.cached).toBeFalsy()
    expect(page.walkCount).toBe(2) // forced full re-walked despite a valid cache
  })
})

describe('CdpBrowserCaller stays undetectable', () => {
  it('the send guard throws for Runtime.enable, Console.enable and Log.enable on a page', async () => {
    for (const m of ['Runtime.enable', 'Console.enable', 'Log.enable']) {
      expect(() => assertUndetectable(m)).toThrow(/sites can notice/)
      const raw = new FakePage('G', { url: 'https://a.test/', title: 'a' })
      await expect(guardPage(raw).send(m)).rejects.toThrow(m)
      expect(raw.sent.some((x) => x.method === m)).toBe(false) // never reached the page
    }
    expect(() => assertUndetectable('Page.enable')).not.toThrow()
    expect(() => assertUndetectable('Runtime.callFunctionOn')).not.toThrow()
  })

  it('runs every probe in the "dool2" isolated world, reuses it, and never uses the main world except fetch', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://a.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    await c.call('click', { tabId, ref: 'e2' })
    await c.call('click', { tabId, at: { x: 500, y: 500 } })
    await c.call('type', { tabId, ref: 'e1', text: 'x' })
    await c.call('navigate', { tabId, url: 'https://a.test/2' })
    await c.call('back', { tabId })
    await c.call('tabs')
    const page = browser.pages[0] as FakePage
    expect(page.mainWorldEvals).toBe(0)
    expect(page.sent.some((x) => x.method === 'Runtime.evaluate')).toBe(false)
    const worlds = page.sent.filter((x) => x.method === 'Page.createIsolatedWorld')
    expect(worlds.every((x) => x.params?.worldName === 'dool2')).toBe(true)
    // One world for the top frame, reused by every later call (no world per call)
    expect(worlds).toHaveLength(1)
    expect(page.sent.filter((x) => x.method === 'Runtime.callFunctionOn').length).toBeGreaterThan(5)
  })

  it('makes a new world when the old one went away with a navigation', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://a.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    page.session.dropContexts()
    const snap = (await c.call('snapshot', { tabId })) as { text: string }
    expect(snap.text).toContain('[e2 버튼 "검색"]')
    expect(page.sent.filter((x) => x.method === 'Page.createIsolatedWorld')).toHaveLength(2)
  })
})

describe('CdpBrowserCaller ref identity', () => {
  // SNAP_TEXT: e1 검색칸 "검색어", e2 버튼 "검색", e3 체크박스 "동의", e4 링크 "자세히" on the top frame F-T0
  async function snapped() {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://shop.test/', title: 'shop', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    const els = page.session.liveOf('F-T0')
    // Each element sits somewhere of its own, so a click shows which one it landed on
    els.forEach((el, i) => {
      el.at = { found: true, x: 100 + i * 100, y: 50, w: 40, h: 20 }
    })
    await c.call('snapshot', { tabId })
    return { c, page, tabId, els }
  }
  const pressedAt = (page: FakePage) => page.sent.find((s) => s.params?.type === 'mousePressed')?.params

  it('a banner inserted above a ref after the snapshot does not shift the click onto another element', async () => {
    const { c, page, tabId, els } = await snapped()
    const banner = page.session.newEl('버튼', '광고 닫기', { found: true, x: 5, y: 5, w: 40, h: 20 })
    page.session.setLive('F-T0', [banner, ...els]) // e2 is now the 3rd interactive element
    const r = (await c.call('click', { tabId, ref: 'e2' })) as { note?: string }
    expect(pressedAt(page)).toMatchObject({ x: 200, y: 50 }) // still the "검색" button, not the banner or e1
    expect(r.note).toBeUndefined()
  })

  it('a ref whose element now reads differently is not clicked, and the error says what changed', async () => {
    const { c, page, tabId, els } = await snapped()
    ;(els[1] as FakeEl).name = '결제 완료'
    const err = await c.call('click', { tabId, ref: 'e2' }).catch((e: Error) => e)
    expect(String(err)).toMatch(/e2 \(버튼 "검색"\) is not on the page any more/)
    expect(String(err)).toContain('now reads 버튼 "결제 완료"')
    expect(String(err)).toMatch(/take a new snapshot/)
    expect(String(err)).not.toMatch(/\bstop\b/i)
    expect(mouseTypes(page)).toEqual([])
  })

  it('a re-rendered element is found again by role and name and the result says so', async () => {
    const { c, page, tabId, els } = await snapped()
    const again = page.session.newEl('버튼', '검색', { found: true, x: 500, y: 600, w: 40, h: 20 })
    page.session.setLive('F-T0', [els[0] as FakeEl, again, els[2] as FakeEl, els[3] as FakeEl]) // old node detached
    const r = (await c.call('click', { tabId, ref: 'e2' })) as { note?: string }
    expect(pressedAt(page)).toMatchObject({ x: 500, y: 600 })
    expect(r.note).toMatch(/the element was removed.*found again by its role and name/)
  })

  it('after a navigation a ref is used only when exactly one element has its role and name', async () => {
    const { c, page, tabId } = await snapped()
    page.session.loaderId = 'L2' // the frame moved to a new document
    page.session.setLive('F-T0', [
      page.session.newEl('버튼', '검색', { found: true, x: 700, y: 10, w: 40, h: 20 }),
    ])
    const r = (await c.call('click', { tabId, ref: 'e2' })) as { note?: string }
    expect(pressedAt(page)).toMatchObject({ x: 700, y: 10 })
    expect(r.note).toContain('the page moved to a new document')
  })

  it('an ambiguous match after the page changed clicks nothing and says how many match', async () => {
    const { c, page, tabId } = await snapped()
    page.session.loaderId = 'L2'
    page.session.setLive('F-T0', [page.session.newEl('버튼', '검색'), page.session.newEl('버튼', '검색')])
    await expect(c.call('click', { tabId, ref: 'e2' })).rejects.toThrow(
      /e2 \(버튼 "검색"\) cannot be told apart any more.*2 elements now have that role and name/,
    )
    expect(mouseTypes(page)).toEqual([])
  })

  it('type checks the field the same way and types nothing into a changed one', async () => {
    const { c, page, tabId, els } = await snapped()
    ;(els[0] as FakeEl).hidden = true
    await expect(c.call('type', { tabId, ref: 'e1', text: 'secret' })).rejects.toThrow(
      /the element is hidden now/,
    )
    expect(page.sent.some((s) => s.method === 'Input.insertText')).toBe(false)
  })

  it('binds refs by backendNodeId at snapshot time and releases the walk objects', async () => {
    const { page } = await snapped()
    expect(page.sent.filter((s) => s.method === 'DOM.describeNode')).toHaveLength(4)
    expect(page.sent.some((s) => s.method === 'Runtime.releaseObjectGroup')).toBe(true)
  })

  it('describe reads the element an action on the ref would land on, not whatever is N-th now', async () => {
    const { c, page, tabId, els } = await snapped()
    page.session.setLive('F-T0', [page.session.newEl('버튼', '광고'), ...els])
    expect(await c.call('describe', { tabId, ref: 'e2' })).toMatchObject({
      found: true,
      role: '버튼',
      name: '검색',
    })
    // Renamed in place: the gate reads what that node says now (an action would refuse it, see locate)
    ;(els[1] as FakeEl).name = '결제 완료'
    expect(await c.call('describe', { tabId, ref: 'e2' })).toMatchObject({ role: '버튼', name: '결제 완료' })
    // Gone after a navigation, nothing with its role and name: nothing to describe
    page.session.loaderId = 'L2'
    page.session.setLive('F-T0', [])
    expect(await c.call('describe', { tabId, ref: 'e2' })).toMatchObject({ found: false })
    expect(await c.call('describe', { tabId, ref: 'e9' })).toEqual({ found: false })
  })
})

describe('CdpBrowserCaller navigation results', () => {
  it('a navigation that fails outright returns its errorText at once instead of waiting out the deadline', async () => {
    const { c } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'chrome-error://chromewebdata/',
          title: '',
          navError: 'net::ERR_NAME_NOT_RESOLVED',
        }),
    )
    const started = Date.now()
    const r = (await c.call('open', { url: 'https://no-such-host.test/' }, 30_000)) as {
      tabId: number
      outcome: string
      errorText?: string
      note: string
    }
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(r.tabId).toBe(1)
    expect(r.outcome).toBe('failed')
    expect(r.errorText).toBe('net::ERR_NAME_NOT_RESOLVED')
    expect(r.note).toContain('could not be opened: net::ERR_NAME_NOT_RESOLVED')
    const n = (await c.call('navigate', { tabId: r.tabId, url: 'https://no-such-host.test/2' })) as {
      outcome: string
    }
    expect(n.outcome).toBe('failed')
  })

  it('a cancelled navigation (ERR_ABORTED, e.g. a download) is not a failure', async () => {
    const { c } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', navError: 'net::ERR_ABORTED' }),
    )
    const r = (await c.call('open', { url: 'https://a.test/file.zip' })) as { outcome: string; note: string }
    expect(r.outcome).toBe('loaded')
    expect(r.note).toContain('ERR_ABORTED')
  })

  it('at the deadline it stops loading and says the content was there but still loading', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://slow.test/',
          title: 's',
          readiness: { state: 'loading', text: true },
        }),
    )
    const r = (await c.call('open', { url: 'https://slow.test/' }, 400)) as { outcome: string; note: string }
    expect(r.outcome).toBe('stopped')
    expect(r.note).toMatch(/still loading after 1 s, so loading was stopped/)
    expect((browser.pages[0] as FakePage).sent.some((x) => x.method === 'Page.stopLoading')).toBe(true)
  })

  it('at the deadline with nothing on the page it says the page did not load', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://down.test/',
          title: '',
          readiness: { state: 'loading', text: false },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://down.test/' }, 300)) as { tabId: number }
    const r = (await c.call('navigate', { tabId, url: 'https://down.test/2' }, 300)) as {
      outcome: string
      note: string
    }
    expect(r.outcome).toBe('not-loaded')
    expect(r.note).toMatch(/did not load within 1 s; loading was stopped/)
    expect((browser.pages[0] as FakePage).sent.filter((x) => x.method === 'Page.stopLoading')).toHaveLength(2)
  })

  it('back goes one history entry back, and says so when there is none', async () => {
    const { c, browser } = caller((i) => new FakePage(`T${i}`, { url: 'https://h.test/', title: 'h' }))
    const { tabId } = (await c.call('open', { url: 'https://h.test/1' })) as { tabId: number }
    const none = (await c.call('back', { tabId })) as { note: string }
    expect(none.note).toContain('no earlier page')
    await c.call('navigate', { tabId, url: 'https://h.test/2' })
    const r = (await c.call('back', { tabId })) as { outcome: string }
    expect(r.outcome).toBe('loaded')
    const page = browser.pages[0] as FakePage
    expect(page.sent.find((x) => x.method === 'Page.navigateToHistoryEntry')?.params).toEqual({ entryId: 0 })
  })
})

describe('CdpBrowserCaller snapshot signature', () => {
  it('a text-only change (same elements) is not served from the cache, and the diff carries the new text', async () => {
    const shared: Record<string, FrameWalkFake> = { 'F-T0': { text: '합계 32,000원\n[e1 버튼 "결제하기"]' } }
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://pay.test/', title: 'pay', frameWalk: shared }),
    )
    const { tabId } = (await c.call('open', { url: 'https://pay.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    await c.call('snapshot', { tabId })
    // Same url, same element count: only the visible text changed
    shared['F-T0'] = { text: '결제 완료\n[e1 버튼 "결제하기"]' }
    page.textHash = 'h1'
    const snap = (await c.call('snapshot', { tabId })) as { text: string; cached?: boolean; mode: string }
    expect(snap.cached).toBeFalsy()
    expect(page.walkCount).toBe(2)
    expect(snap.mode).toBe('diff')
    expect(snap.text).toContain('no ref changed')
    expect(snap.text).toContain('new text:\n결제 완료')
    expect(snap.text).not.toContain('[e1') // the unchanged mark is not repeated
    // Nothing changed since: the cache answers again
    const again = (await c.call('snapshot', { tabId })) as { cached?: boolean }
    expect(again.cached).toBe(true)
  })

  it('the signature probe hashes visible text in the isolated world', async () => {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://a.test/', title: 'a', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://a.test/' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    const probe = (browser.pages[0] as FakePage).sent.find(
      (x) =>
        x.method === 'Runtime.callFunctionOn' &&
        String(x.params?.functionDeclaration).includes('getElementsByTagName'),
    )
    expect(String(probe?.params?.functionDeclaration)).toContain('innerText')
    expect(probe?.params?.executionContextId).toBeDefined()
  })
})

describe('CdpBrowserCaller after the browser closed by itself', () => {
  /** A caller whose every launch makes a new FakeBrowser (the idle close ends the old one) */
  function relaunching() {
    const browsers: FakeBrowser[] = []
    const c = new CdpBrowserCaller({
      dataDir: '/tmp/dool2-test',
      launch: async () => {
        const n = browsers.length
        const b = new FakeBrowser(
          (i) =>
            new FakePage(`B${n}T${i}`, { url: 'https://shop.test/cart', title: 'cart', snapshot: SNAP_TEXT }),
        )
        browsers.push(b)
        return b
      },
    })
    return { c, browsers }
  }

  it('reopens the tab under the same id at its last url, and says so once', async () => {
    const { c, browsers } = relaunching()
    const { tabId } = (await c.call('open', { url: 'https://shop.test/cart' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    ;(browsers[0] as FakeBrowser).die() // idle close
    await new Promise((r) => setTimeout(r, 0))
    const snap = (await c.call('snapshot', { tabId })) as { tabId: number; text: string; reopened?: string }
    expect(browsers).toHaveLength(2)
    expect(snap.tabId).toBe(tabId)
    expect(snap.text).toContain('[e2 버튼 "검색"]')
    expect(snap.reopened).toMatch(
      /closed after being idle.*opened again at https:\/\/shop\.test\/cart \(loaded\)/,
    )
    expect((browsers[1] as FakeBrowser).pages[0]?.navigated).toEqual(['https://shop.test/cart'])
    const next = (await c.call('snapshot', { tabId })) as { reopened?: string }
    expect(next.reopened).toBeUndefined()
  })

  it('refs from before the close are refused instead of clicking on the new page by position', async () => {
    const { c, browsers } = relaunching()
    const { tabId } = (await c.call('open', { url: 'https://shop.test/cart' })) as { tabId: number }
    await c.call('snapshot', { tabId })
    ;(browsers[0] as FakeBrowser).die()
    await new Promise((r) => setTimeout(r, 0))
    await expect(c.call('click', { tabId, ref: 'e2' })).rejects.toThrow(/not a ref from the last snapshot/)
    expect(mouseTypes((browsers[1] as FakeBrowser).pages[0] as FakePage)).toEqual([])
  })

  it('notices a dead browser without an exit signal, lists its tabs, and close does not reopen', async () => {
    const { c, browsers } = relaunching()
    const a = (await c.call('open', { url: 'https://shop.test/a' })) as { tabId: number }
    const b = (await c.call('open', { url: 'https://shop.test/b' })) as { tabId: number }
    ;(browsers[0] as FakeBrowser).running = false // gone, and no exited event seen
    const { tabs } = (await c.call('tabs')) as { tabs: { tabId: number; url: string }[] }
    expect(tabs.map((t) => t.tabId).sort()).toEqual([a.tabId, b.tabId])
    await c.call('close', { tabId: a.tabId })
    expect(browsers).toHaveLength(1) // nothing relaunched for a close
    await expect(c.call('snapshot', { tabId: a.tabId })).rejects.toThrow(/No tab/)
    const snap = (await c.call('snapshot', { tabId: b.tabId })) as { reopened?: string }
    expect(snap.reopened).toContain('opened again at')
    expect(browsers).toHaveLength(2)
  })
})

describe('CdpBrowserCaller action receipts and nothing on screen', () => {
  async function opened(onClick?: (page: FakePage, browser: FakeBrowser) => void) {
    const { c, browser } = caller(
      (i) => new FakePage(`T${i}`, { url: 'https://shop.test/', title: 'shop', snapshot: SNAP_TEXT }),
    )
    const { tabId } = (await c.call('open', { url: 'https://shop.test/' })) as { tabId: number }
    const page = browser.pages[0] as FakePage
    if (onClick) page.onClick = (p) => onClick(p, browser)
    await c.call('snapshot', { tabId })
    return { c, browser, page, tabId }
  }
  type Receipted = { receipt: Record<string, unknown> }

  it('sets up the browser and every tab so nothing pops up', async () => {
    const { browser, page } = await opened()
    const methods = browser.browserSent.map((x) => x.method)
    expect(methods).toContain('Target.setDiscoverTargets')
    expect(browser.browserSent.find((x) => x.method === 'Browser.setDownloadBehavior')?.params).toMatchObject(
      {
        behavior: 'allow',
        downloadPath: '/tmp/dool2-test/downloads',
        eventsEnabled: true,
      },
    )
    const denied = browser.browserSent.filter((x) => x.method === 'Browser.setPermission')
    expect(denied.map((x) => (x.params?.permission as { name?: string } | undefined)?.name)).toEqual(
      expect.arrayContaining(['geolocation', 'notifications', 'camera', 'microphone']),
    )
    expect(denied.every((x) => x.params?.setting === 'denied')).toBe(true)
    const scripts = page.sent.filter((x) => x.method === 'Page.addScriptToEvaluateOnNewDocument')
    expect(scripts).toHaveLength(2)
    expect(String(scripts[0]?.params?.source)).toContain('window.print = function print')
    expect(scripts[1]?.params?.worldName).toBe('dool2')
    expect(page.sent.find((x) => x.method === 'Page.setInterceptFileChooserDialog')?.params).toEqual({
      enabled: true,
    })
  })

  it('a click that changes nothing says so', async () => {
    const { c, tabId } = await opened()
    const r = (await c.call('click', { tabId, ref: 'e2' })) as Receipted
    expect(r.receipt).toEqual({ navigated: false, popups: [], changed: false })
  })

  it('reports a navigation, a change and a dialog the click caused', async () => {
    const { c, tabId } = await opened((p, b) => {
      p.textHash = 'after'
      b.emit('Page.frameNavigated', { frame: { id: 'F-T0' } }, p.sessionId)
      b.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Added to cart' }, p.sessionId)
    })
    const r = (await c.call('click', { tabId, ref: 'e2' })) as Receipted
    expect(r.receipt).toMatchObject({
      navigated: true,
      changed: true,
      dialog: { type: 'alert', message: 'Added to cart' },
    })
  })

  it('adopts a popup as a hidden tab and names it in the receipt', async () => {
    const { c, browser, tabId } = await opened((p, b) => {
      b.emit('Target.targetCreated', {
        targetInfo: { targetId: 'POP', type: 'page', openerId: p.targetId, url: 'https://pay.test/popup' },
      })
    })
    const r = (await c.call('click', { tabId, ref: 'e2' })) as Receipted
    expect(r.receipt.popups).toEqual([{ tabId: 2, url: 'https://pay.test/popup' }])
    expect(browser.browserSent.find((x) => x.method === 'Browser.setWindowBounds')?.params).toMatchObject({
      windowId: 77,
      bounds: { left: -32000, top: 32000 },
    })
    const { tabs } = (await c.call('tabs')) as { tabs: { tabId: number; active: boolean }[] }
    expect(tabs.map((t) => t.tabId)).toEqual([1, 2])
    expect(tabs.find((t) => t.tabId === 1)?.active).toBe(true) // the popup does not take focus
    // The popup is a working tab of its own
    const snap = (await c.call('snapshot', { tabId: 2 })) as { url: string }
    expect(snap.url).toBe('https://pay.test/popup')
    // And it goes away when the page closes it
    const popup = browser.pages.find((x) => x.targetId === 'POP') as FakePage
    browser.emit('Target.detachedFromTarget', { sessionId: popup.sessionId })
    await expect(c.call('snapshot', { tabId: 2 })).rejects.toThrow(/No tab 2/)
  })

  it('reports a download into the downloads folder', async () => {
    const { c, tabId } = await opened((p, b) => {
      b.emit('Browser.downloadWillBegin', {
        frameId: p.targetId,
        guid: 'g1',
        url: 'https://shop.test/receipt.pdf',
        suggestedFilename: 'receipt.pdf',
      })
      b.emit('Browser.downloadProgress', { guid: 'g1', state: 'completed' })
    })
    const r = (await c.call('click', { tabId, ref: 'e2' })) as Receipted
    expect(r.receipt.download).toEqual({
      file: '/tmp/dool2-test/downloads/receipt.pdf',
      url: 'https://shop.test/receipt.pdf',
      state: 'completed',
    })
  })

  it('turns window.print into a PDF file, and reports file choosers and permission requests', async () => {
    const { c, page, tabId } = await opened((p, b) => {
      p.seen.push('print', 'location')
      b.emit(
        'Page.fileChooserOpened',
        { frameId: 'F-T0', mode: 'selectSingle', backendNodeId: 5 },
        p.sessionId,
      )
    })
    const r = (await c.call('click', { tabId, ref: 'e2' })) as Receipted
    const printed = r.receipt.printed as { file: string; pages: number }
    expect(printed.file).toMatch(/^\/tmp\/dool2-test\/prints\/shop\.test-.*\.pdf$/)
    expect(printed.pages).toBe(2)
    expect(page.sent.some((x) => x.method === 'Page.printToPDF')).toBe(true)
    expect(r.receipt.fileChooser).toEqual({ mode: 'selectSingle' })
    expect(r.receipt.permissions).toEqual(['location'])
  })

  it('a navigation stopped at its deadline says so in the receipt', async () => {
    const { c, browser } = caller(
      (i) =>
        new FakePage(`T${i}`, {
          url: 'https://slow.test/',
          title: 's',
          readiness: { state: 'loading', text: true },
        }),
    )
    const { tabId } = (await c.call('open', { url: 'https://slow.test/' }, 300)) as { tabId: number }
    const r = (await c.call('navigate', { tabId, url: 'https://slow.test/2' }, 300)) as Receipted
    expect(String(r.receipt.stopped)).toContain('loading was stopped')
    expect(browser.pages).toHaveLength(1)
  })
})
