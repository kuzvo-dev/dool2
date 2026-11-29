// Tabs of their own for sub-agents (ADR 0062, ADR 0070). The ledger sits between a browser caller (CdpBrowserCaller)
// and the page bridges of sub-agents. Each sub-agent gets a lease: a caller that
//   - opens its tabs in the background (they never become the active tab the person's mirror shows),
//   - only reaches the tabs it opened (and the popups those tabs opened), never the main conversation's or another
//     sub-agent's tab,
//   - holds the sites its tabs are on: opening or navigating to a site another live lease is on is refused with the
//     reason, so two sub-agents never fight over one site's session (the per-site limit, enforced in the browser
//     whatever the `task` call declared),
//   - when read-only (an explore sub-agent), refuses the calls that act above reading: typing, filling inputs,
//     submit keys, non-GET fetches, printing to a file and remote input,
//   - closes all its tabs on release (the sub-agent finished, failed or was cancelled); later calls are refused.
// The main conversation keeps using the caller directly; its tabs are not in the ledger.

/** The slice of a browser caller the ledger needs (CdpBrowserCaller satisfies it). */
export interface LeaseCaller {
  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
}

export interface LeaseOptions {
  /** Who holds the lease (the sub-agent id), for refusals and logs. */
  owner: string
  /** Refuse calls that act above reading (explore sub-agents). */
  readOnly?: boolean
}

/** One sub-agent's hold on the browser. */
export interface TabLease {
  readonly owner: string
  /** A caller scoped to this lease's tabs. Hand it to createPageBridge. */
  readonly caller: LeaseCaller
  /** The tabs this lease holds right now. */
  tabs(): number[]
  /** The sites (hosts) this lease's tabs are on. */
  sites(): string[]
  /** Close every tab of this lease and free its sites. Idempotent. */
  release(): Promise<void>
}

/** The host of a URL for the one-per-site rule, lowercased, without a leading www. Undefined for non-web pages. */
export function leaseSite(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return u.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return undefined
  }
}

/** Calls a read-only lease never makes, whatever their arguments. */
const READ_ONLY_REFUSED = new Set(['type', 'input', 'pdf', 'remote'])

/** A key that submits a form (Enter / Return / Space on a button). Mirrors the engine's isSubmitKey. */
function submitKey(key: unknown): boolean {
  const k = typeof key === 'string' ? key : ''
  return /enter|return/i.test(k) || k === ' ' || /^space$/i.test(k)
}

/** Why a read-only lease refuses this call, or undefined when it may run. */
export function readOnlyRefusal(cmd: string, args: Record<string, unknown>): string | undefined {
  if (READ_ONLY_REFUSED.has(cmd))
    return `an explore sub-agent only reads and moves through pages; \`${cmd}\` acts on the page`
  if (cmd === 'press' && submitKey(args.key))
    return 'an explore sub-agent only reads; a submit key would send what is on the page'
  if (cmd === 'fetch') {
    const method = typeof args.method === 'string' ? args.method.toUpperCase() : 'GET'
    if (method !== 'GET' && method !== 'HEAD')
      return `an explore sub-agent only reads; a ${method} request would change something on the site`
  }
  return undefined
}

interface LeaseState {
  owner: string
  readOnly: boolean
  /** tabId → the site its page is on (undefined for about:blank and the like) */
  tabs: Map<number, string | undefined>
  released: boolean
}

/** The ledger of sub-agent tabs over one browser caller. */
export class TabLedger {
  readonly #caller: LeaseCaller
  readonly #leases = new Set<LeaseState>()

  constructor(caller: LeaseCaller) {
    this.#caller = caller
  }

  /** Leases alive right now. */
  get size(): number {
    return this.#leases.size
  }

  /** The lease on `site` other than `self`, if any. */
  #holder(site: string | undefined, self: LeaseState): LeaseState | undefined {
    if (!site) return undefined
    for (const l of this.#leases) {
      if (l === self) continue
      for (const s of l.tabs.values()) if (s === site) return l
    }
    return undefined
  }

  /** Give a sub-agent its own hold on the browser. */
  lease(opts: LeaseOptions): TabLease {
    const state: LeaseState = {
      owner: opts.owner,
      readOnly: opts.readOnly === true,
      tabs: new Map(),
      released: false,
    }
    this.#leases.add(state)
    const caller = this.#caller
    const ledger = this

    const siteBusy = (url: unknown): void => {
      const site = leaseSite(typeof url === 'string' ? url : undefined)
      const other = ledger.#holder(site, state)
      if (other)
        throw new Error(
          `Another sub-agent (${other.owner}) is on ${site} right now; one sub-agent works on a site at a time. Work on another site meanwhile, or try again once it is done.`,
        )
    }
    /** Record where a call left the tab, and any popups it opened (they belong to this lease too). */
    const note = (tabId: number | undefined, result: unknown): void => {
      if (!result || typeof result !== 'object') return
      const r = result as { url?: unknown; receipt?: { popups?: { tabId: number; url: string }[] } }
      if (tabId !== undefined && state.tabs.has(tabId) && typeof r.url === 'string')
        state.tabs.set(tabId, leaseSite(r.url))
      for (const p of r.receipt?.popups ?? []) state.tabs.set(p.tabId, leaseSite(p.url))
    }

    const leased: LeaseCaller = {
      async call(cmd, args = {}, timeoutMs) {
        if (state.released)
          throw new Error(`This sub-agent (${state.owner}) has finished; its tabs are closed.`)
        if (state.readOnly) {
          const why = readOnlyRefusal(cmd, args)
          if (why) throw new Error(`Refused: ${why}.`)
        }
        if (cmd === 'tabs') {
          const all = (await caller.call('tabs', {}, timeoutMs)) as {
            tabs?: { tabId: number; url: string; title: string; active: boolean }[]
          }
          return { tabs: (all.tabs ?? []).filter((t) => state.tabs.has(t.tabId)) }
        }
        if (cmd === 'open') {
          siteBusy(args.url)
          // Background: the tab never becomes the active one the person's mirror follows.
          const r = (await caller.call('open', { ...args, background: true }, timeoutMs)) as {
            tabId?: number
            url?: string
          }
          if (typeof r?.tabId === 'number') {
            state.tabs.set(r.tabId, leaseSite(typeof args.url === 'string' ? args.url : r.url))
            note(r.tabId, r)
          }
          return r
        }
        const tabId = typeof args.tabId === 'number' ? args.tabId : Number(args.tabId)
        if (!state.tabs.has(tabId))
          throw new Error(
            `Tab ${String(args.tabId)} is not one of this sub-agent's tabs; open a page first to get a tab of its own.`,
          )
        if (cmd === 'focus') return {} // a sub-agent's tab stays in the background
        if (cmd === 'close') {
          state.tabs.delete(tabId)
          return caller.call('close', { tabId }, timeoutMs)
        }
        if (cmd === 'navigate') siteBusy(args.url)
        const r = await caller.call(cmd, args, timeoutMs)
        note(tabId, r)
        return r
      },
    }

    return {
      owner: state.owner,
      caller: leased,
      tabs: () => [...state.tabs.keys()],
      sites: () => [...new Set([...state.tabs.values()].filter((s): s is string => !!s))],
      async release() {
        if (state.released) return
        state.released = true
        const ids = [...state.tabs.keys()]
        state.tabs.clear()
        ledger.#leases.delete(state)
        await Promise.all(ids.map((tabId) => caller.call('close', { tabId }).catch(() => {})))
      },
    }
  }

  /** Release every lease (the browser is closing). */
  async releaseAll(): Promise<void> {
    // Each lease's release removes it; collect first.
    const all = [...this.#leases]
    this.#leases.clear()
    await Promise.all(
      all.flatMap((l) => {
        l.released = true
        const ids = [...l.tabs.keys()]
        l.tabs.clear()
        return ids.map((tabId) => this.#caller.call('close', { tabId }).catch(() => {}))
      }),
    )
  }
}
