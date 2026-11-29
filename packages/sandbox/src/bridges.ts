// The host bridges the sandbox injects as read-only globals (ADR 0045, ADR 0046): the broad hand that drives the
// page, the vault (masked), PC apps, and files. The daemon supplies the real implementations; this file is only the
// typed contract and the action classification the autonomy gate reads. The bridge objects are the ONLY host surface
// reachable from inside QuickJS; everything else (network, fs, process, the host globals) stays out.

import type { ActionTier, GatedAction } from '@dool2/core'

// --- page ---------------------------------------------------------------------------------------------------------

/** One actionable node of a page snapshot. `ref` is the opaque handle later calls (click/type) refer to. */
export interface PageNode {
  ref: string
  role: string
  name?: string
}

export interface PageSnapshot {
  url: string
  title: string
  nodes: PageNode[]
}

/**
 * What the live page says about an element, for the autonomy gate: its role, accessible name, the short text around
 * it, and the form it would submit (with its non-secret field values, never a password, one-time code or card
 * number). Produced by {@link PageBridge.describe}.
 */
export interface TargetDescription {
  found: boolean
  role?: string
  name?: string
  tag?: string
  type?: string
  /** The closest short text around the element (a few ancestors up), for unnamed icon buttons. */
  near?: string
  /** The page origin the element lives on. */
  origin?: string
  /**
   * The element's form: where it posts, what its submit button says, and its non-secret fields (prefilled or typed;
   * never a password), so the gate can show who a submit goes to.
   */
  form?: {
    action?: string
    method?: string
    submit?: string
    fields?: { name?: string; label?: string; value?: string }[]
  }
  /**
   * Text elsewhere on the page that may name who a pay or contact goes to when the element itself names nobody
   * (ADR 0070): the enclosing form, dialog or section, the element's aria descriptions, the page's confirmation or
   * summary boxes, the visible page text, and text a person cannot see (hidden elements, comments, `title`/`alt`
   * attributes, same-origin frames). The gate reads it only to show and flag a recipient, never to trust one or to
   * lower a tier. Each text is cut short.
   */
  context?: PageContextText[]
}

/** Where a piece of {@link TargetDescription.context} text was found, from closest to the element to farthest. */
export type PageContextWhere = 'region' | 'described' | 'summary' | 'page' | 'frame' | 'hidden'

/** One piece of page text around an action, for the recipient reader. */
export interface PageContextText {
  where: PageContextWhere
  text: string
}

export interface FetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
}

export interface FetchResponse {
  status: number
  headers: Record<string, string>
  body: string
}

/**
 * A Playwright-ish read/act surface over Dool2's own hidden Chromium (ADR 0046). The real implementation drives the
 * browser over a DevTools pipe; here it is an async interface. Prefer the data path (`fetch` with the user session)
 * before clicking.
 */
export interface PageBridge {
  snapshot(): Promise<PageSnapshot>
  fetch(url: string, opts?: FetchOptions): Promise<FetchResponse>
  goto(url: string): Promise<void>
  click(ref: string): Promise<void>
  type(ref: string, text: string): Promise<void>
  press(key: string): Promise<void>
  /**
   * Type a value into a field WITHOUT that value ever being visible to the brain. This is the vault's path: the vault
   * (host-side) reads a secret it holds and types it straight into the field, so a password/TOTP/PIN never crosses
   * into the sandbox or the transcript. It is deliberately NOT in {@link BRIDGE_METHODS} (the brain-facing surface),
   * so only host code — the vault bridge — can call it. Optional so existing in-memory page fakes stay valid; callers
   * fall back to {@link type} when it is absent.
   */
  fill?(ref: string, value: string): Promise<void>
  /**
   * Describe the element behind `ref` (or the focused element when `ref` is omitted) from the LIVE page, read-only.
   * The gate uses it to classify an action by what it really targets rather than by its label. Host-only like
   * {@link fill}: not in {@link BRIDGE_METHODS}. Optional so in-memory fakes stay valid; the gate falls back to the
   * latest snapshot when it is absent.
   */
  describe?(ref?: string): Promise<TargetDescription>
  /**
   * The browser tab id page.* works in now, or undefined before the first goto. Host-only like {@link fill}: the
   * daemon reads it to hand that tab to the person (ADR 0056) and to refuse acting calls on a tab the person holds.
   */
  currentTab?(): number | undefined
}

// --- vault --------------------------------------------------------------------------------------------------------

/**
 * A masked vault item. This is everything the AI may see about a credential: never a password, TOTP seed, or card
 * number. Filling happens by opaque `id`, so the secret value is placed into the page by the daemon and never passes
 * through the sandbox (Aside's design, REPORT §8.1).
 */
export interface VaultItemSummary {
  id: string
  site: string
  username: string
  hasTotp: boolean
}

/**
 * The vault surface. By construction it has no method that returns a secret value: `listItems` returns masked
 * summaries, and `fillLogin`/`fillTotp` act by `id` and resolve to nothing. Secrets reach the page through the
 * daemon, not the AI.
 */
export interface VaultBridge {
  listItems(): Promise<VaultItemSummary[]>
  fillLogin(id: string): Promise<void>
  fillTotp(id: string): Promise<void>
  /**
   * Type the stored payment PIN into the site's secure keypad. Available only in full-auto (ADR 0047): the vault
   * refuses at any other level, because the PIN is stored only there. Like the other fills, the value is typed
   * host-side and never returned. Optional so existing fakes stay valid.
   */
  fillPaymentPin?(id: string): Promise<void>
  /**
   * The person's payment methods by name, main one first (ADR 0023, 0083): "Naver Pay", "Shinhan Card · ending 1234".
   * Preferences only; no card number, expiry, CVC or password exists in them. Optional so existing fakes stay valid.
   */
  payMethods?(): Promise<PayMethodSummary[]>
}

/** One payment method as the AI sees it: a name and a short detail, never a secret. */
export interface PayMethodSummary {
  id: string
  title: string
  detail: string
  main: boolean
}

// --- pc -----------------------------------------------------------------------------------------------------------

export interface PcNode {
  nodeId: string
  role: string
  name?: string
}

export interface PcSnapshot {
  app: string
  nodes: PcNode[]
}

/** PC-app control (the mac/windows hands helper). Stub interface for v2; the real one drives the accessibility tree. */
export interface PcBridge {
  snapshot(): Promise<PcSnapshot>
  launch(app: string): Promise<void>
  click(nodeId: string): Promise<void>
  type(nodeId: string, text: string): Promise<void>
}

// --- fs -----------------------------------------------------------------------------------------------------------

/** File access within a single allowed root. The real implementation confines every path to that root. */
export interface FsBridge {
  read(path: string): Promise<string>
  list(path: string): Promise<string[]>
  write(path: string, content: string): Promise<void>
}

// --- routines -----------------------------------------------------------------------------------------------------

/** One routine as the code hand sees it (ADR 0069, 0074): the person's repeating request and its RRULE. */
export interface RoutineView {
  id: string
  rrule: string
  prompt: string
  enabled: boolean
  /** When it runs next / ran last (ISO time), when known. */
  nextRunAt?: string
  lastRunAt?: string
}

/** What changes on a routine; omitted fields stay. */
export interface RoutinePatch {
  rrule?: string
  prompt?: string
  enabled?: boolean
}

/**
 * The person's routines (ADR 0074): the same daemon API the schedule screen uses. `add`/`update` act and `remove`
 * deletes, so they pass the gate like any acting call. A refused RRULE or an unknown id rejects with the reason.
 */
export interface RoutinesBridge {
  list(): Promise<RoutineView[]>
  add(routine: { rrule: string; prompt: string }): Promise<RoutineView>
  update(id: string, patch: RoutinePatch): Promise<RoutineView>
  remove(id: string): Promise<void>
}

// --- the set the sandbox injects --------------------------------------------------------------------------------

export interface HostBridges {
  page: PageBridge
  vault: VaultBridge
  pc: PcBridge
  fs: FsBridge
  /** The person's routines. Omitted → every call says routines are not available in this session. */
  routines?: RoutinesBridge
}

export type BridgeName = keyof HostBridges

/**
 * Metadata for one bridge method. A read method is never gated. An acting method (it moves through a screen, fills a
 * login, launches an app, writes a file) is reported to the daemon's gate before it runs: `classify` turns the call
 * into a {@link GatedAction} the gate can weigh (ADR 0047). The gate itself is NOT implemented in the sandbox; this
 * is only the seam.
 */
export interface BridgeMethodMeta {
  /** Whether the call acts. A function decides per call (page.fetch: a GET reads, a POST acts). */
  acting: boolean | ((args: readonly unknown[]) => boolean)
  classify?: (args: readonly unknown[]) => GatedAction
}

/** Whether this call of a bridge method acts (and so must pass the gate). */
export function isActingCall(meta: BridgeMethodMeta, args: readonly unknown[]): boolean {
  return typeof meta.acting === 'function' ? meta.acting(args) : meta.acting
}

/** The HTTP method a page.fetch call uses, upper-cased. Missing or non-string means GET (the fetch default). */
export function fetchMethodOf(args: readonly unknown[]): string {
  const opts = args[1]
  const m = opts && typeof opts === 'object' ? (opts as FetchOptions).method : undefined
  return typeof m === 'string' && m.trim() ? m.trim().toUpperCase() : 'GET'
}

/** Methods that only read. Anything else (POST, PUT, PATCH, DELETE, unknown) can change state and is acting. */
const READ_METHODS = new Set(['GET', 'HEAD'])

/**
 * Classify a write fetch. A request that changes state on the user's own session (send a message, place an order,
 * delete a post) is as hard to undo as the click that would do the same, so it starts at `contact` (a DELETE at
 * `delete`); the engine's classifier may raise it further (a pay endpoint) or, when a skill declares the endpoint a
 * safe write, lower it to `act`.
 */
function classifyFetch(args: readonly unknown[]): GatedAction {
  const method = fetchMethodOf(args)
  const url = asString(args[0])
  const opts = args[1] && typeof args[1] === 'object' ? (args[1] as FetchOptions) : undefined
  const body = typeof opts?.body === 'string' ? opts.body : undefined
  return {
    tier: method === 'DELETE' ? 'delete' : 'contact',
    label: `fetch ${method} ${url}`,
    target: { kind: 'page-fetch', method, url, ...(body !== undefined ? { body } : {}) },
  }
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

const act = (label: string, tier: ActionTier = 'act'): GatedAction => ({ tier, label })

/** "<rrule>: <prompt>" of a routine argument, for the gate label (no secrets: the person's own schedule words). */
function routineLabel(v: unknown): string {
  if (!v || typeof v !== 'object') return ''
  const r = v as { rrule?: unknown; prompt?: unknown; enabled?: unknown }
  const parts = [
    typeof r.rrule === 'string' ? r.rrule : '',
    typeof r.prompt === 'string' ? r.prompt.slice(0, 80) : '',
    typeof r.enabled === 'boolean' ? (r.enabled ? 'on' : 'off') : '',
  ].filter(Boolean)
  return parts.join(': ')
}

/**
 * Every method each bridge exposes, and how an acting call is classified for the gate. The sandbox injects exactly
 * these methods and nothing else, so this table is also the allow-list of the host surface.
 *
 * The default tier here is conservative (`act`); the daemon's gate refines it with page/skill context — for example a
 * click whose target the snapshot shows is a pay button becomes `pay`. The seam carries tier, label, and (later)
 * amount, so the gate has what it needs.
 */
export const BRIDGE_METHODS: Record<BridgeName, Record<string, BridgeMethodMeta>> = {
  page: {
    snapshot: { acting: false },
    // GET/HEAD read; any other method writes under the user's session and is gated like the click it replaces.
    fetch: { acting: (a) => !READ_METHODS.has(fetchMethodOf(a)), classify: classifyFetch },
    goto: {
      acting: true,
      classify: (a) => ({
        ...act(`goto ${asString(a[0])}`),
        target: { kind: 'page-goto', url: asString(a[0]) },
      }),
    },
    click: {
      acting: true,
      classify: (a) => ({
        ...act(`click ${asString(a[0])}`),
        target: { kind: 'page-ref', method: 'click', ref: asString(a[0]) },
      }),
    },
    type: {
      acting: true,
      classify: (a) => ({
        ...act(`type into ${asString(a[0])}`),
        target: { kind: 'page-ref', method: 'type', ref: asString(a[0]) },
      }),
    },
    press: {
      acting: true,
      classify: (a) => ({
        ...act(`press ${asString(a[0])}`),
        target: { kind: 'page-key', key: asString(a[0]) },
      }),
    },
  },
  vault: {
    listItems: { acting: false },
    payMethods: { acting: false },
    fillLogin: { acting: true, classify: (a) => act(`fill login ${asString(a[0])}`) },
    fillTotp: { acting: true, classify: (a) => act(`fill TOTP ${asString(a[0])}`) },
    // Labelled without pay-words on purpose: the PIN fill is a sub-step, gated as a plain `act`; whether it may run
    // at all is the vault's full-auto guard (paymentPinAvailable, ADR 0047), not a per-action phone signature.
    fillPaymentPin: { acting: true, classify: (a) => act(`fill secure keypad ${asString(a[0])}`) },
  },
  pc: {
    snapshot: { acting: false },
    launch: { acting: true, classify: (a) => act(`launch app ${asString(a[0])}`) },
    click: {
      acting: true,
      classify: (a) => ({
        ...act(`pc click ${asString(a[0])}`),
        target: { kind: 'pc-node', method: 'click', nodeId: asString(a[0]) },
      }),
    },
    type: {
      acting: true,
      classify: (a) => ({
        ...act(`pc type into ${asString(a[0])}`),
        target: { kind: 'pc-node', method: 'type', nodeId: asString(a[0]) },
      }),
    },
  },
  fs: {
    read: { acting: false },
    list: { acting: false },
    write: { acting: true, classify: (a) => act(`write file ${asString(a[0])}`) },
  },
  routines: {
    list: { acting: false },
    add: { acting: true, classify: (a) => act(`add routine ${routineLabel(a[0])}`) },
    update: {
      acting: true,
      classify: (a) => act(`change routine ${asString(a[0])} ${routineLabel(a[1])}`.trim()),
    },
    remove: { acting: true, classify: (a) => act(`delete routine ${asString(a[0])}`, 'delete') },
  },
}
