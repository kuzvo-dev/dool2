// The real `page` host-bridge adapter (v2). Behind the sandbox's read-only `page` bridge contract
// (@dool2/sandbox PageBridge) it drives Dool2's own hidden Chromium — the merged CdpBrowserCaller in
// @dool2/browser, which speaks over a DevTools pipe (ADR 0046). The v2 engine injects host bridges into the
// code-execution hand; until now the `page` bridge was a fake (makeFakeBridges). This is the real one: each
// PageBridge method maps onto exactly one CdpBrowserCaller command, and each acting method (goto/click/type/press)
// is reported to the autonomy gate seam (a GatedAction) BEFORE it calls the caller, so a gate can weigh it.
//
// Dependency injection: the adapter talks only to a minimal `BrowserCallerLike` (just `call`). CdpBrowserCaller
// satisfies it; tests inject a fake caller and never launch real Chromium.
//
// Mapping (bridge method -> caller command):
//   snapshot()        -> call('snapshot', {tabId})           read, not gated; text marks parsed into nodes
//   fetch(url, opts)  -> call('fetch', {tabId, url, ...})    the data path (user-session fetch); GET/HEAD read,
//                                                             any other method acts (gated like a click)
//   goto(url)         -> call('open', {url}) | call('navigate', {tabId, url})   acting
//   click(ref)        -> call('click', {tabId, ref})         acting
//   type(ref, text)   -> call('type', {tabId, ref, text})    acting
//   press(key)        -> call('press', {tabId, key})         acting

import type { ActionTier, GatedAction } from '@dool2/core'
import {
  BRIDGE_METHODS,
  type FetchOptions,
  type FetchResponse,
  isActingCall,
  type PageBridge,
  type PageContextWhere,
  type PageNode,
  type PageSnapshot,
  type TargetDescription,
} from '@dool2/sandbox'

/**
 * The slice of CdpBrowserCaller this adapter needs: one `call(cmd, args, timeoutMs)`. CdpBrowserCaller satisfies
 * it; tests inject a fake with the same shape so no real Chromium launches.
 */
export interface BrowserCallerLike {
  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
}

/** The acting page methods the gate weighs. `snapshot` only reads; `fetch` acts unless it is a GET/HEAD. */
export type PageActingMethod = 'goto' | 'click' | 'type' | 'press' | 'fetch'

export interface CreatePageBridgeOptions {
  /**
   * Called with the {@link GatedAction} just before an acting method (goto/click/type/press) calls the caller, so a
   * gate can weigh it (ADR 0047). Throw/reject to stop the action: the bridge method then rejects, which is how a
   * blocked or unsigned action surfaces to the model. The caller command never runs in that case.
   *
   * Leave this unset when the adapter is injected into the Sandbox as `bridges.page`: the Sandbox already reports
   * acting calls to the engine's gate via its BRIDGE_METHODS table, so setting `onAction` here too would gate the
   * same action twice. Set it when driving the browser directly, outside the sandbox.
   */
  onAction?: (action: GatedAction) => void | Promise<void>
  /**
   * Override the default (conservative `act`) classification — e.g. a skill that knows the clicked node is a pay
   * button returns `{ tier: 'pay', ... }`. The default keeps every page action at `act`; the engine/skill refines
   * it from page context.
   */
  classify?: (method: PageActingMethod, args: readonly unknown[]) => GatedAction
  /** Per-call timeout forwarded to the caller (ms). Omitted -> the caller's own default. */
  timeoutMs?: number
  /** A tab id that is already open; otherwise the first `goto` opens one. */
  tabId?: number
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

const act = (label: string, tier: ActionTier = 'act'): GatedAction => ({ tier, label })

/** Default classification. Labels mirror @dool2/sandbox's BRIDGE_METHODS.page so the adapter and sandbox read alike. */
function defaultClassify(method: PageActingMethod, args: readonly unknown[]): GatedAction {
  switch (method) {
    case 'goto':
      return act(`goto ${asString(args[0])}`)
    case 'click':
      return act(`click ${asString(args[0])}`)
    case 'type':
      return act(`type into ${asString(args[0])}`)
    case 'press':
      return act(`press ${asString(args[0])}`)
    case 'fetch':
      return fetchMeta.classify?.(args) ?? act(`fetch ${asString(args[0])}`)
  }
}

/** The sandbox's own fetch metadata, so the adapter and the sandbox agree on which fetches act. */
const fetchMeta = BRIDGE_METHODS.page.fetch as NonNullable<(typeof BRIDGE_METHODS.page)['fetch']>

/** How a navigation ended, as the caller's open/navigate/back report it (see CdpBrowserCaller LoadResult) */
interface LoadResult {
  outcome?: 'loaded' | 'stopped' | 'not-loaded' | 'failed'
  note?: string
  errorText?: string
}

/** What an acting caller command caused (CdpBrowserCaller ActionReceipt) */
export interface ActionReceipt {
  navigated?: boolean
  popups?: { tabId: number; url: string }[]
  dialog?: { type: string; message: string }
  download?: { file: string; url?: string; state: string }
  changed?: boolean
  stopped?: string
  printed?: { file: string; pages: number }
  fileChooser?: { mode: string }
  permissions?: string[]
}

/** The parts of an acting command's result this adapter turns into its result text */
interface ActingResult extends LoadResult {
  url?: string
  receipt?: ActionReceipt
  /** The ref was found again after the page changed (cdp-caller locate) */
  note?: string
  /** The tab was opened again after the browser closed by itself */
  reopened?: string
}

/**
 * The result text of an acting page method: what the action caused, in plain sentences, so the code (and the brain
 * reading its output) knows without another snapshot whether the page moved, a window opened, a dialog was closed, a
 * file was produced, or something was asked for. Every fact comes from the caller's receipt; nothing is guessed.
 */
export function receiptText(r: ActingResult | undefined, followed?: { tabId: number; url: string }): string {
  if (!r || typeof r !== 'object') return 'Done.'
  const out: string[] = []
  if (r.reopened) out.push(r.reopened)
  if (r.note && r.outcome === undefined) out.push(r.note)
  if (r.outcome !== undefined && r.note) out.push(r.note)
  const rc = r.receipt
  if (rc) {
    if (r.outcome === undefined) {
      if (rc.navigated) out.push(`The page moved to ${r.url ?? 'a new address'}.`)
      else out.push(rc.changed ? 'The page changed.' : 'The page did not change.')
    }
    if (rc.stopped && r.outcome === undefined) out.push(rc.stopped)
    for (const p of rc.popups ?? [])
      out.push(
        followed && p.tabId === followed.tabId
          ? `A new window opened at ${p.url}; page.* now works in it (when it closes, page.* returns to this one).`
          : `A new window opened at ${p.url}.`,
      )
    if (rc.dialog)
      out.push(
        `The page showed ${/^[aeiou]/.test(rc.dialog.type) ? 'an' : 'a'} ${rc.dialog.type} dialog "${rc.dialog.message}"; it was ${rc.dialog.type === 'beforeunload' ? 'accepted' : 'dismissed'}.`,
      )
    if (rc.download) out.push(`A file was downloaded to ${rc.download.file} (${rc.download.state}).`)
    if (rc.printed)
      out.push(
        `The page asked to print; it was saved as a PDF instead: ${rc.printed.file} (${rc.printed.pages} page${rc.printed.pages === 1 ? '' : 's'}).`,
      )
    if (rc.fileChooser)
      out.push(
        `The page opened a file picker (${rc.fileChooser.mode === 'selectMultiple' ? 'several files' : 'one file'}); nothing was shown on screen.`,
      )
    if (rc.permissions?.length) out.push(`The page asked for ${rc.permissions.join(', ')}; that was denied.`)
  }
  return out.length ? out.join(' ') : 'Done.'
}

/** The fields this adapter reads back from the caller's `snapshot` command. */
interface CallerSnapshot {
  url?: string
  title?: string
  text?: string
}

/**
 * Parse the inline ref marks a CdpBrowserCaller snapshot embeds — `[eN role "name"]` for the top document and
 * `[fMeN role "name"]` for an element inside the M-th frame, where `role` is a single (possibly Korean) word and the
 * quoted name is optional — into the sandbox's PageNode[]. The caller's snapshot walk (cdp-caller FRAME_WALK_FN) emits
 * exactly this form; a frame-qualified ref is passed straight back to the caller, which resolves it to the right frame.
 */
export function parseNodes(text: string): PageNode[] {
  const nodes: PageNode[] = []
  const re = /\[((?:f\d+)?e\d+)\s+(\S+?)(?:\s+"([^"]*)")?\]/g
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const ref = m[1]
    const role = m[2]
    const name = m[3]
    if (ref === undefined || role === undefined) continue
    nodes.push(name !== undefined ? { ref, role, name } : { ref, role })
  }
  return nodes
}

/**
 * Build a real `page` {@link PageBridge} backed by a {@link BrowserCallerLike} (the merged CdpBrowserCaller). The
 * result can be dropped in as the sandbox/engine `page` bridge. It manages the current tab id (opened on the first
 * `goto`) and reports a {@link GatedAction} before every acting call when `onAction` is supplied.
 */
export function createPageBridge(caller: BrowserCallerLike, opts: CreatePageBridgeOptions = {}): PageBridge {
  const classify = opts.classify ?? defaultClassify
  const timeoutMs = opts.timeoutMs
  let tabId = opts.tabId

  const call = (cmd: string, args: Record<string, unknown>): Promise<unknown> =>
    caller.call(cmd, args, timeoutMs)

  const requireTab = (method: string): number => {
    if (tabId === undefined)
      throw new Error(`No page is open yet; call page.goto(url) before page.${method}().`)
    return tabId
  }

  /** The address of the last goto, to open the page again if its tab is gone */
  let lastUrl: string | undefined
  /** Tabs this bridge followed into a popup from, newest last: when a popup closes, page.* returns to its opener */
  const openers: number[] = []

  /** After an action: follow a window it opened (a payment window, a login popup), and say so in the result text */
  const afterAction = (r: unknown): string => {
    const res = r as ActingResult | undefined
    const popup = res?.receipt?.popups?.at(-1)
    if (popup && tabId !== undefined) {
      openers.push(tabId)
      tabId = popup.tabId
    }
    return receiptText(res, popup)
  }

  /**
   * A command on the current tab. The caller opens a tab its idle browser close took away again by itself; this covers
   * a tab that is gone for good (closed, or a caller that does not reopen): the page is opened again at the last goto
   * address under a new tab id. A read (snapshot/fetch/describe) is then retried; an action is not, because refs from
   * the old page mean nothing on the new one, and the error says so.
   */
  const onTab = async (cmd: string, args: Record<string, unknown>, retry: boolean): Promise<unknown> => {
    try {
      return await call(cmd, { ...args, tabId })
    } catch (err) {
      const gone = /^No tab \S+ in Dool2's browser/.test(err instanceof Error ? err.message : '')
      if (!gone) throw err
      // A popup this bridge followed closed itself (a payment window done): back to the page that opened it
      const opener = openers.pop()
      if (opener !== undefined) {
        tabId = opener
        if (retry) return onTab(cmd, args, retry)
        throw new Error(
          'The window page.* was working in closed itself, so page.* is back on the page that opened it. Nothing ' +
            'was done: take a snapshot and use a ref from it.',
        )
      }
      if (lastUrl === undefined) throw err
      const opened = (await call('open', { url: lastUrl })) as { tabId?: number }
      if (typeof opened.tabId !== 'number') throw err
      tabId = opened.tabId
      if (retry) return call(cmd, { ...args, tabId })
      throw new Error(
        `The page's tab was closed, so it was opened again at ${lastUrl}; refs from before are gone. Nothing was done: ` +
          `take a snapshot and use a ref from it.`,
      )
    }
  }

  const report = async (method: PageActingMethod, args: readonly unknown[]): Promise<void> => {
    if (opts.onAction) await opts.onAction(classify(method, args))
  }

  return {
    currentTab(): number | undefined {
      return tabId
    },

    async snapshot(): Promise<PageSnapshot> {
      requireTab('snapshot')
      const r = (await onTab('snapshot', {}, true)) as CallerSnapshot
      return { url: r.url ?? '', title: r.title ?? '', nodes: parseNodes(r.text ?? '') }
    },

    async fetch(url: string, fetchOpts?: FetchOptions): Promise<FetchResponse> {
      // The data path: a fetch issued inside the page under the user's live session (cookies), preferred over
      // clicking through a UI. It maps to the `fetch` command on the caller, which runs the site's own window.fetch
      // in the page's main world with credentials:'include' (@dool2/browser CdpBrowserCaller). The caller returns a
      // richer shape (ok/statusText/url/truncated/json); the sandbox FetchResponse contract exposes only status,
      // headers and body, so we narrow to those here. A GET/HEAD reads and is not gated; any other method changes
      // state as the user and is reported like a click.
      requireTab('fetch')
      const args = [url, ...(fetchOpts !== undefined ? [fetchOpts] : [])]
      const acting = isActingCall(fetchMeta, args)
      if (acting) await report('fetch', args)
      const r = (await onTab(
        'fetch',
        {
          url,
          ...(fetchOpts?.method !== undefined ? { method: fetchOpts.method } : {}),
          ...(fetchOpts?.headers !== undefined ? { headers: fetchOpts.headers } : {}),
          ...(fetchOpts?.body !== undefined ? { body: fetchOpts.body } : {}),
        },
        !acting,
      )) as Partial<FetchResponse>
      return {
        status: typeof r.status === 'number' ? r.status : 0,
        headers: r.headers ?? {},
        body: typeof r.body === 'string' ? r.body : '',
      }
    },

    // goto/click/type/press resolve to their result text (receiptText): what the action caused. The sandbox contract
    // types them `Promise<void>`, but the sandbox hands whatever they resolve to back to the code, so the text reaches
    // the brain; a caller that ignores it loses nothing.
    async goto(url: string): Promise<void> {
      await report('goto', [url])
      lastUrl = url
      let r: LoadResult | undefined
      if (tabId !== undefined) {
        try {
          r = (await call('navigate', { tabId, url })) as LoadResult
        } catch (err) {
          // The tab is gone: open a new one below instead of failing the navigation
          if (!/^No tab \S+ in Dool2's browser/.test(err instanceof Error ? err.message : '')) throw err
          tabId = undefined
        }
      }
      if (tabId === undefined) {
        const opened = (await call('open', { url })) as { tabId?: number } & LoadResult
        if (typeof opened.tabId !== 'number') throw new Error('browser `open` did not return a tabId')
        tabId = opened.tabId
        r = opened
      }
      // The browser could not open the address at all (no such host, refused, offline): say so instead of reading
      // the browser's error page as if it were the site. A slow page is not an error: its note travels with the result
      if (r?.outcome === 'failed')
        throw new Error(r.note ?? `Could not open ${url}: ${r.errorText ?? 'unknown error'}`)
      return afterAction(r) as unknown as undefined
    },

    async click(ref: string): Promise<void> {
      requireTab('click')
      await report('click', [ref])
      return afterAction(await onTab('click', { ref }, false)) as unknown as undefined
    },

    async type(ref: string, text: string): Promise<void> {
      requireTab('type')
      await report('type', [ref, text])
      return afterAction(await onTab('type', { ref, text }, false)) as unknown as undefined
    },

    async press(key: string): Promise<void> {
      requireTab('press')
      await report('press', [key])
      return afterAction(await onTab('press', { key }, false)) as unknown as undefined
    },

    // Read-only element description for the gate (host-only, not brain-facing). Never reported to onAction.
    async describe(ref?: string): Promise<TargetDescription> {
      requireTab('describe')
      const r = (await onTab('describe', ref !== undefined ? { ref } : {}, true)) as
        | Partial<TargetDescription>
        | undefined
      return toDescription(r)
    },

    // The vault's secret fill. It maps to the same browser `type` command as {@link type}, but is a distinct host
    // method that is NOT exposed to the brain (it is absent from @dool2/sandbox BRIDGE_METHODS). It is not reported to
    // `onAction`: the fill is a sub-step of an already-gated vault action (vault.fillLogin/fillTotp/fillPaymentPin), so
    // gating it here too would weigh the same action twice. The value is typed into the field and never read back.
    async fill(ref: string, value: string): Promise<void> {
      requireTab('fill')
      await onTab('type', { ref, text: value }, false)
    },
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

/** Narrow the caller's describe result to the sandbox contract, dropping anything unexpected. */
function toDescription(r: Partial<TargetDescription> | undefined): TargetDescription {
  if (!r || r.found !== true) return { found: false }
  const form = r.form && typeof r.form === 'object' ? r.form : undefined
  const out: TargetDescription = { found: true }
  for (const key of ['role', 'name', 'tag', 'type', 'near', 'origin'] as const) {
    const v = str(r[key])
    if (v !== undefined) out[key] = v
  }
  if (form) {
    const f: NonNullable<TargetDescription['form']> = {}
    const action = str(form.action)
    const method = str(form.method)
    const submit = str(form.submit)
    if (action !== undefined) f.action = action
    if (method !== undefined) f.method = method
    if (submit !== undefined) f.submit = submit
    if (Array.isArray(form.fields)) {
      const fields = (form.fields as unknown[])
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        .slice(0, 20)
        .map((x) => {
          const name = str(x.name)
          const label = str(x.label)
          const value = str(x.value)
          return {
            ...(name !== undefined ? { name } : {}),
            ...(label !== undefined ? { label } : {}),
            ...(value !== undefined ? { value } : {}),
          }
        })
      if (fields.length > 0) f.fields = fields
    }
    out.form = f
  }
  if (Array.isArray(r.context)) {
    const context = (r.context as unknown[])
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
      .filter((x) => typeof x.where === 'string' && CONTEXT_WHERE.has(x.where as PageContextWhere))
      .slice(0, 12)
      .flatMap((x) => {
        const text = str(x.text)
        return text !== undefined ? [{ where: x.where as PageContextWhere, text: text.slice(0, 6000) }] : []
      })
    if (context.length > 0) out.context = context
  }
  return out
}

const CONTEXT_WHERE: ReadonlySet<PageContextWhere> = new Set([
  'region',
  'described',
  'summary',
  'page',
  'frame',
  'hidden',
])
