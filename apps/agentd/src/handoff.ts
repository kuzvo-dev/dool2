// Handing one browser tab to the person (ADR 0056). Dool2's browser is invisible, so when a step only a person may do
// comes up — a CAPTCHA or an identity check — Dool2 hands that ONE tab over: the person sees it live (Chromium's
// screencast, as JPEG frames) on the paired phone or in the desktop pane, and their taps, typing, keys and scrolls go
// into that tab as real input events. Dool2 never solves these steps itself.
//
// Each tab has an owner:
//   dool2          the normal state: Dool2's page/vault calls act on it.
//   handedToPerson Dool2 asked the person to take it; nobody has opened the view yet.
//   person         the person opened the view or sent input.
// While a tab is not Dool2's, every acting page call on it (goto/click/type/press/fill, a write fetch) and every vault
// fill fails with a clear result instead of running. "Done" (phone or desktop) gives the tab back, and the turn that
// asked continues: the `ask` call that started the hand-off returns only then.
//
// Who can reach this: the daemon's own callers only — the desktop window (IPC) and the phone links, which accept a
// hand-off message only from a paired device. Input is accepted only for a tab that is handed over now. Frames are page
// pixels (the same as a screenshot): they are passed on, never logged, never written to disk.

import { parseNodes } from '@dool2/page-bridge'
import type { RemoteForm } from '@dool2/protocol'
import type { HostBridges, PageBridge, VaultBridge } from '@dool2/sandbox'
import { HandoffForms } from './handoff-form.js'

/** Who holds a tab now. */
export type TabOwner = 'dool2' | 'handedToPerson' | 'person'

/** Why a tab is handed over: the two steps only the person may do (the `ask` reasons the engine allows, ADR 0052). */
export type HandoffWhy = 'captcha' | 'identity'

/** Where the person acted from. */
export type HandoffSource = 'phone' | 'pc'

/** One tab handed to the person, as the screens show it. */
export interface HandoffView {
  /** Stable id of this hand-off (one per begin()). */
  id: string
  tabId: number
  /** What the person is asked to do, in Dool2's words (the `ask` question). */
  reason: string
  why: HandoffWhy
  owner: Exclude<TabOwner, 'dool2'>
  startedAt: number
}

/** How a hand-off ended: the person pressed Done, or it was cancelled (the turn stopped). */
export type HandoffEnd = { outcome: 'done'; by: HandoffSource } | { outcome: 'cancelled' }

/** A change the screens follow (a new hand-off card, the person took it, it ended). */
export type HandoffChange =
  | { type: 'start'; view: HandoffView }
  | { type: 'owner'; view: HandoffView }
  | { type: 'end'; view: HandoffView; end: HandoffEnd }

/** One live frame of a handed-over tab: base64 JPEG bytes. Never logged or stored. */
export interface HandoffFrame {
  tabId: number
  data: string
  at: number
}

/** The person's input on the handed-over tab. Coordinates are ratios (0-1) of the frame. */
export type RemoteInput =
  | { action: 'tap'; x: number; y: number }
  | { action: 'text'; text: string }
  | { action: 'key'; key: string }
  | { action: 'scroll'; dy: number; x?: number; y?: number }

export type RemoteInputResult =
  | { ok: true }
  | { ok: false; reason: 'not-handed-over' | 'invalid' | 'no-browser' | 'failed' }

/** The slice of the browser caller a hand-off needs (CdpBrowserCaller satisfies it; tests pass a fake). */
export interface HandoffCaller {
  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
  onScreencastFrame?(tabId: number, cb: (frame: { data: string; mime: string }) => void): () => void
}

export interface HandoffOptions {
  /** The live browser. Without one (offline/fake page) hand-offs still gate the tab, but there is nothing to show. */
  caller?: HandoffCaller
  /** Clock seam (unix ms). */
  now?: () => number
  /** At most one frame per this many ms to each viewer (rate limit). Default 200 (5 per second). */
  minFrameMs?: number
  /** How long a pulled screencast keeps running after the last pull (the shipped app pulls frame by frame). */
  pullIdleMs?: number
}

/** Thrown for an acting call on a tab the person holds. The message is what the brain reads. */
export class HandoffBusyError extends Error {
  readonly tabId: number
  constructor(tabId: number, why: HandoffWhy) {
    super(
      `The person is using this tab now (it was handed to them for ${why === 'captcha' ? 'a CAPTCHA' : 'an identity check'}), so nothing was done on it. ` +
        'When they press Done the tab comes back and this turn continues; take a fresh snapshot then. Work that does not need this tab can go on meanwhile.',
    )
    this.name = 'HandoffBusyError'
    this.tabId = tabId
  }
}

interface Entry {
  view: HandoffView
  done: Promise<HandoffEnd>
  resolve: (end: HandoffEnd) => void
}

interface Viewer {
  onFrame: (frame: HandoffFrame | null) => void
  lastAt: number
}

interface Cast {
  viewers: Set<Viewer>
  unsubscribe: () => void
  latest?: HandoffFrame
  pullTimer?: ReturnType<typeof setTimeout>
  pulled: boolean
}

const TEXT_MAX = 2_000

/** Check and normalize a remote input from a phone/desktop message. Undefined when it is not a valid input. */
export function parseRemoteInput(raw: unknown): RemoteInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const ratio = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined
  switch (r.action) {
    case 'tap': {
      const x = ratio(r.x)
      const y = ratio(r.y)
      return x !== undefined && y !== undefined ? { action: 'tap', x, y } : undefined
    }
    case 'text':
      return typeof r.text === 'string' && r.text.length > 0
        ? { action: 'text', text: r.text.slice(0, TEXT_MAX) }
        : undefined
    case 'key':
      return typeof r.key === 'string' && r.key.length > 0 && r.key.length <= 20
        ? { action: 'key', key: r.key }
        : undefined
    case 'scroll': {
      if (typeof r.dy !== 'number' || !Number.isFinite(r.dy) || r.dy === 0) return undefined
      const x = ratio(r.x)
      const y = ratio(r.y)
      return {
        action: 'scroll',
        dy: r.dy,
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
      }
    }
    default:
      return undefined
  }
}

export class HandoffController {
  #caller: HandoffCaller | undefined
  readonly #now: () => number
  readonly #minFrameMs: number
  readonly #pullIdleMs: number
  readonly #entries = new Map<number, Entry>()
  readonly #casts = new Map<number, Cast>()
  readonly #listeners = new Set<(change: HandoffChange) => void>()
  /** The fields-only view of handed-over tabs (handoff-form.ts, ADR 0084). */
  readonly #forms = new HandoffForms()
  #seq = 0

  constructor(opts: HandoffOptions = {}) {
    this.#caller = opts.caller
    this.#now = opts.now ?? Date.now
    this.#minFrameMs = opts.minFrameMs ?? 200
    this.#pullIdleMs = opts.pullIdleMs ?? 3_000
  }

  /** Attach the live browser later (the host builds it after the daemon). */
  setCaller(caller: HandoffCaller | undefined): void {
    this.#caller = caller
  }

  /** Who holds this tab now. */
  owner(tabId: number | undefined): TabOwner {
    if (tabId === undefined) return 'dool2'
    return this.#entries.get(tabId)?.view.owner ?? 'dool2'
  }

  /** Every tab handed over now, oldest first. */
  active(): HandoffView[] {
    return [...this.#entries.values()].map((e) => ({ ...e.view }))
  }

  /** The hand-off of this tab, if it is handed over. */
  get(tabId: number): HandoffView | undefined {
    const e = this.#entries.get(tabId)
    return e ? { ...e.view } : undefined
  }

  /** Follow hand-off changes. Returns an unsubscribe. */
  onChange(cb: (change: HandoffChange) => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  /**
   * Hand a tab to the person. Resolves when they press Done, or `cancelled` when `signal` aborts (the turn stopped) or
   * cancelAll() runs. A tab already handed over is not handed again: the call waits on the same hand-off.
   */
  begin(opts: { tabId: number; reason: string; why: HandoffWhy; signal?: AbortSignal }): Promise<HandoffEnd> {
    const existing = this.#entries.get(opts.tabId)
    if (existing) return existing.done
    let resolve: (end: HandoffEnd) => void = () => {}
    const done = new Promise<HandoffEnd>((r) => {
      resolve = r
    })
    const view: HandoffView = {
      id: `h${++this.#seq}`,
      tabId: opts.tabId,
      reason: opts.reason.trim().slice(0, 300),
      why: opts.why,
      owner: 'handedToPerson',
      startedAt: this.#now(),
    }
    this.#entries.set(opts.tabId, { view, done, resolve })
    this.#emit({ type: 'start', view: { ...view } })
    if (opts.signal) {
      if (opts.signal.aborted) this.#end(opts.tabId, { outcome: 'cancelled' })
      else
        opts.signal.addEventListener('abort', () => this.#end(opts.tabId, { outcome: 'cancelled' }), {
          once: true,
        })
    }
    return done
  }

  /** The person opened the view (or acted): the tab is theirs now. */
  claim(tabId: number): boolean {
    const e = this.#entries.get(tabId)
    if (!e) return false
    if (e.view.owner !== 'person') {
      e.view.owner = 'person'
      this.#emit({ type: 'owner', view: { ...e.view } })
    }
    return true
  }

  /** The person pressed Done: the tab goes back to Dool2 and the waiting turn continues. */
  done(tabId: number, by: HandoffSource): boolean {
    return this.#end(tabId, { outcome: 'done', by })
  }

  /** Cancel every hand-off (the big stop). Returns how many were open. */
  cancelAll(): number {
    const tabs = [...this.#entries.keys()]
    for (const t of tabs) this.#end(t, { outcome: 'cancelled' })
    return tabs.length
  }

  /** Throw the clear "the person is using this tab" error when the tab is not Dool2's. */
  assertDool2(tabId: number | undefined): void {
    if (tabId === undefined) return
    const e = this.#entries.get(tabId)
    if (e) throw new HandoffBusyError(tabId, e.view.why)
  }

  /** The person's input on a handed-over tab, as real input events on that tab only. */
  async input(tabId: number, raw: unknown): Promise<RemoteInputResult> {
    if (!this.#entries.has(tabId)) return { ok: false, reason: 'not-handed-over' }
    const input = parseRemoteInput(raw)
    if (!input) return { ok: false, reason: 'invalid' }
    if (!this.#caller) return { ok: false, reason: 'no-browser' }
    this.claim(tabId)
    try {
      await this.#caller.call('remote', { tabId, ...input }, 10_000)
      return { ok: true }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  }

  /**
   * Open a page in a tab of its own and hand it to the person straight away (a one-tap sign-in, ADR 0084): the
   * provider button whose name contains one of `press` is pressed first, so the person lands on the provider's own
   * screen. Resolves with the tab and the hand-off's end; Dool2 never acts on the tab while it is handed over.
   */
  async handNew(opts: {
    url: string
    reason: string
    why: HandoffWhy
    press?: readonly string[]
  }): Promise<
    { ok: true; tabId: number; done: Promise<HandoffEnd> } | { ok: false; reason: 'no-browser' | 'failed' }
  > {
    const caller = this.#caller
    if (!caller) return { ok: false, reason: 'no-browser' }
    let tabId: number
    try {
      const opened = (await caller.call('open', { url: opts.url }, 30_000)) as { tabId?: unknown }
      if (typeof opened.tabId !== 'number') return { ok: false, reason: 'failed' }
      tabId = opened.tabId
    } catch {
      return { ok: false, reason: 'failed' }
    }
    const words = (opts.press ?? []).map((w) => w.toLowerCase()).filter(Boolean)
    if (words.length) {
      try {
        const snap = (await caller.call('snapshot', { tabId, scope: 'full', mode: 'full' }, 20_000)) as {
          text?: string
        }
        const hit = parseNodes(snap.text ?? '').find(
          (n) => n.name && words.some((w) => (n.name as string).toLowerCase().includes(w)),
        )
        if (hit) await caller.call('click', { tabId, ref: hit.ref }, 20_000)
      } catch {
        // The button could not be pressed: the person still gets the sign-in page and picks the provider there.
      }
    }
    return { ok: true, tabId, done: this.begin({ tabId, reason: opts.reason, why: opts.why }) }
  }

  /** The visible text of a tab Dool2 holds again (to check a sign-in finished). Empty when it cannot be read. */
  async pageText(tabId: number): Promise<string> {
    if (!this.#caller || this.#entries.has(tabId)) return ''
    try {
      const snap = (await this.#caller.call('snapshot', { tabId, scope: 'full', mode: 'full' }, 20_000)) as {
        text?: string
      }
      return snap.text ?? ''
    } catch {
      return ''
    }
  }

  /**
   * The fields-only form of a handed-over tab (ADR 0084): its text fields (labels, never values) and buttons. Only
   * while the tab is handed over; opening it counts as the person taking the tab.
   */
  async form(
    tabId: number,
  ): Promise<
    { ok: true; form: RemoteForm } | { ok: false; reason: 'not-handed-over' | 'no-browser' | 'failed' }
  > {
    if (!this.#entries.has(tabId)) return { ok: false, reason: 'not-handed-over' }
    if (!this.#caller) return { ok: false, reason: 'no-browser' }
    this.claim(tabId)
    try {
      return { ok: true, form: await this.#forms.form(this.#caller, tabId) }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  }

  /**
   * Type the person's values into the fields the form listed for this tab and press the named button (ADR 0084). Only
   * while the tab is handed over; values go into the page, never anywhere else.
   */
  async formFill(tabId: number, values: unknown, press: unknown): Promise<RemoteInputResult> {
    if (!this.#entries.has(tabId)) return { ok: false, reason: 'not-handed-over' }
    if (!this.#caller) return { ok: false, reason: 'no-browser' }
    this.claim(tabId)
    try {
      await this.#forms.fill(this.#caller, tabId, values, press)
      return { ok: true }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  }

  /**
   * Watch a handed-over tab live: frames go to `onFrame` at most every minFrameMs; `null` means the hand-off ended (or
   * there is no live browser). Returns a stop function, or undefined when the tab is not handed over.
   */
  async watch(
    tabId: number,
    onFrame: (frame: HandoffFrame | null) => void,
  ): Promise<(() => void) | undefined> {
    if (!this.#entries.has(tabId)) return undefined
    const cast = await this.#cast(tabId)
    if (!cast) {
      onFrame(null)
      return () => {}
    }
    const viewer: Viewer = { onFrame, lastAt: 0 }
    cast.viewers.add(viewer)
    if (cast.latest) this.#deliver(viewer, cast.latest)
    return () => {
      cast.viewers.delete(viewer)
      this.#maybeStop(tabId)
    }
  }

  /**
   * The latest frame of a handed-over tab, for a viewer that pulls frame by frame (the shipped phone app). Keeps a
   * screencast running while pulls keep coming; falls back to one screenshot before the first frame arrives.
   */
  async frame(tabId: number): Promise<HandoffFrame | undefined> {
    if (!this.#entries.has(tabId) || !this.#caller) return undefined
    const cast = await this.#cast(tabId)
    if (cast) {
      cast.pulled = true
      if (cast.pullTimer) clearTimeout(cast.pullTimer)
      cast.pullTimer = setTimeout(() => {
        cast.pulled = false
        this.#maybeStop(tabId)
      }, this.#pullIdleMs)
      cast.pullTimer.unref?.()
      if (cast.latest) return cast.latest
    }
    try {
      const shot = (await this.#caller.call('screenshot', { tabId }, 10_000)) as { data?: string }
      return typeof shot.data === 'string' && shot.data
        ? { tabId, data: shot.data, at: this.#now() }
        : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Wrap the host bridges so Dool2's acting calls fail on a tab the person holds: page goto/click/type/press/fill and
   * write fetches, and the vault fills (which type into the current tab). Reads (snapshot, GET fetch) still work.
   */
  guardBridges(bridges: HostBridges): HostBridges {
    const page = this.guardPage(bridges.page)
    return { ...bridges, page, vault: this.guardVault(bridges.vault, page) }
  }

  guardPage(page: PageBridge): PageBridge {
    const tab = (): number | undefined => page.currentTab?.()
    const guarded: PageBridge = {
      snapshot: () => page.snapshot(),
      fetch: async (url, opts) => {
        const method = (opts?.method ?? 'GET').toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') this.assertDool2(tab())
        return page.fetch(url, opts)
      },
      goto: async (url) => {
        this.assertDool2(tab())
        return page.goto(url)
      },
      click: async (ref) => {
        this.assertDool2(tab())
        return page.click(ref)
      },
      type: async (ref, text) => {
        this.assertDool2(tab())
        return page.type(ref, text)
      },
      press: async (key) => {
        this.assertDool2(tab())
        return page.press(key)
      },
    }
    if (page.fill)
      guarded.fill = async (ref, value) => {
        this.assertDool2(tab())
        return (page.fill as NonNullable<PageBridge['fill']>).call(page, ref, value)
      }
    if (page.describe)
      guarded.describe = (ref) => (page.describe as NonNullable<PageBridge['describe']>).call(page, ref)
    if (page.currentTab) guarded.currentTab = () => page.currentTab?.()
    return guarded
  }

  guardVault(vault: VaultBridge, page: PageBridge): VaultBridge {
    const tab = (): number | undefined => page.currentTab?.()
    const guarded: VaultBridge = {
      listItems: () => vault.listItems(),
      fillLogin: async (id) => {
        this.assertDool2(tab())
        return vault.fillLogin(id)
      },
      fillTotp: async (id) => {
        this.assertDool2(tab())
        return vault.fillTotp(id)
      },
    }
    if (vault.fillPaymentPin)
      guarded.fillPaymentPin = async (id) => {
        this.assertDool2(tab())
        return (vault.fillPaymentPin as NonNullable<VaultBridge['fillPaymentPin']>).call(vault, id)
      }
    // Keep any extra host-side methods the vault bridge carries (they read nothing secret into the brain).
    return Object.assign(Object.create(Object.getPrototypeOf(vault) as object), vault, guarded) as VaultBridge
  }

  // --- internals ----------------------------------------------------------------------------------------------------

  #emit(change: HandoffChange): void {
    for (const l of this.#listeners) {
      try {
        l(change)
      } catch {
        // A failing listener never breaks the hand-off.
      }
    }
  }

  #end(tabId: number, end: HandoffEnd): boolean {
    const e = this.#entries.get(tabId)
    if (!e) return false
    this.#entries.delete(tabId)
    this.#forms.forget(tabId)
    this.#stopCast(tabId)
    e.resolve(end)
    this.#emit({ type: 'end', view: { ...e.view }, end })
    return true
  }

  async #cast(tabId: number): Promise<Cast | undefined> {
    const existing = this.#casts.get(tabId)
    if (existing) return existing
    const caller = this.#caller
    if (!caller?.onScreencastFrame) return undefined
    const cast: Cast = { viewers: new Set(), unsubscribe: () => {}, pulled: false }
    this.#casts.set(tabId, cast)
    cast.unsubscribe = caller.onScreencastFrame(tabId, (f) => {
      const frame: HandoffFrame = { tabId, data: f.data, at: this.#now() }
      cast.latest = frame
      for (const v of cast.viewers) this.#deliver(v, frame)
    })
    try {
      await caller.call(
        'screencast',
        { tabId, action: 'start', quality: 50, maxWidth: 1080, maxHeight: 1920 },
        10_000,
      )
    } catch {
      cast.unsubscribe()
      this.#casts.delete(tabId)
      return undefined
    }
    return cast
  }

  #deliver(viewer: Viewer, frame: HandoffFrame): void {
    if (frame.at - viewer.lastAt < this.#minFrameMs) return
    viewer.lastAt = frame.at
    try {
      viewer.onFrame(frame)
    } catch {
      // A failing viewer never breaks the cast.
    }
  }

  #maybeStop(tabId: number): void {
    const cast = this.#casts.get(tabId)
    if (!cast || cast.viewers.size > 0 || cast.pulled) return
    this.#stopCast(tabId, false)
  }

  #stopCast(tabId: number, notify = true): void {
    const cast = this.#casts.get(tabId)
    if (!cast) return
    this.#casts.delete(tabId)
    if (cast.pullTimer) clearTimeout(cast.pullTimer)
    cast.unsubscribe()
    if (notify)
      for (const v of cast.viewers) {
        try {
          v.onFrame(null)
        } catch {
          // ignore
        }
      }
    cast.viewers.clear()
    void this.#caller?.call('screencast', { tabId, action: 'stop' }, 10_000).catch(() => {})
  }
}
