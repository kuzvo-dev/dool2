// A simple in-memory vault for the v2 daemon, standing in for @dool2/vault's full secret store until it is wired.
// Its one job is to prove the boundary AND do a real fill: the AI is only ever handed masked summaries
// (toAgentSummary) and acts by opaque id; the daemon holds the full VaultItem (password, card number, TOTP seed, PIN)
// here and types the secret straight into the page through the page bridge's `fill` — a secret never crosses into the
// sandbox or the model's transcript (ADR 0011/0023/0047, threat T15/T22). The fill reuses @dool2/vault's own
// fillLogin/fillTotp/fillPaymentPin, so the secret-handling logic lives in one place.

import { randomBytes } from 'node:crypto'
import type { AutonomyLevel } from '@dool2/core'
import type { PayMethod, VaultEntry } from '@dool2/protocol'
import { payMethodDetail, payMethodTitle } from '@dool2/protocol/pay-methods'
import type {
  PageBridge,
  PageSnapshot,
  PayMethodSummary,
  VaultBridge,
  VaultItemSummary,
} from '@dool2/sandbox'
import type { LoginFieldHint, LoginHints, SkillMeta } from '@dool2/skill-sdk'
import { resolveSkills } from '@dool2/skill-sdk'
import {
  type AgentAccessPolicy,
  canAgentUse,
  canFillTotp,
  findLoginItemsForUrl,
  type LoginFieldTargets,
  type PageFiller,
  paymentPinAvailable,
  type SecureKeypad,
  toAgentSummary,
  type UrlBindingSettings,
  urlMatchesSite,
  type VaultItem,
  fillLogin as vaultFillLogin,
  fillPaymentPin as vaultFillPaymentPin,
  fillTotp as vaultFillTotp,
} from '@dool2/vault'

/** Default life of an unlock session (the UI lock), ms. The desktop/phone pass their own when they call unlock(). */
export const DEFAULT_UNLOCK_TTL_MS = 5 * 60_000
/** Default life of the agent-access window within an unlock, ms. Defaults to the UI session's length when unset. */
export const DEFAULT_AGENT_WINDOW_MS = DEFAULT_UNLOCK_TTL_MS

/** What an explicit unlock opens. The desktop/phone call {@link InMemoryVault.unlock} with these (ADR 0011/0023). */
export interface UnlockOptions {
  /** How long the UI unlock session lasts from now, ms. Defaults to {@link DEFAULT_UNLOCK_TTL_MS}. */
  ttlMs?: number
  /**
   * How long the agent-access window lasts from now, ms — the window `while-unlocked` fills consult, kept separate
   * from the UI lock so the agent can be given a shorter leash than the screen. Defaults to `ttlMs`.
   */
  agentTtlMs?: number
}

/**
 * A seam that asks the user (phone-first) for a login the vault does not yet hold. Set by the phone link
 * (legacy-phone.ts) via {@link InMemoryVault.setLoginRequester}; read by the vault bridge's fillLogin so the engine can
 * obtain a credential mid-task instead of giving up. It only PUTS the request to the person and returns at once:
 * true when a login sheet is now showing (or already was) on a paired phone, false when nobody can be asked (no phone
 * paired, or the seam is unwired). It never waits for the answer — a sandbox run is short, and a fill must never
 * happen after the turn that asked has ended, against a page that may have moved on. The answer goes phone->vault only
 * (never the AI), and the phone link starts the follow-up turn that does the fill against the then-current tab.
 */
export type LoginRequester = (ctx: { url: string }) => boolean

/**
 * One agent fill, recorded for the activity log (ADR 0047). No secret: only the opaque id, the kind, a masked
 * non-secret label, and when it happened. The actor is always the agent here (a person's own fills are not recorded
 * through this path).
 */
export interface VaultFillEvent {
  actor: 'agent'
  id: string
  kind: 'login' | 'totp' | 'payment-pin'
  /** A non-secret label for the item (its user-given name, else its site, else its id). Never a secret. */
  masked: string
  /** Unix ms when the fill happened (from the vault's clock, so a fake clock drives it in tests). */
  at: number
}

/**
 * One vault operation a paired phone asked for over the relay (reveal / set / delete), recorded whether it ran or was
 * refused. No secret: only the phone, the operation, the item id, the outcome and when.
 */
export interface VaultRemoteEvent {
  actor: 'phone'
  /** The paired phone's relay device id. */
  phone: string
  op: 'reveal' | 'set' | 'delete'
  id: string
  ok: boolean
  /** Why it was refused (machine reason), absent when it ran. */
  reason?: string
  at: number
}

/** Construction knobs for {@link InMemoryVault}: a clock (for tests) and the account's default agent-access policy. */
export interface InMemoryVaultOptions {
  /** The clock the lock model and audit log read. Defaults to Date.now; a test passes a fake clock. */
  now?: () => number
  /** The account's default agent-access policy (per-item overrides win). Defaults to 'while-unlocked'. */
  accountPolicy?: AgentAccessPolicy
  /** Restored per-item times (from the daemon store), so a reloaded item keeps when it was added and last used. */
  itemTimes?: (id: string) => { createdAt: number; lastUsedAt?: number } | undefined
}

/**
 * A minimal in-memory vault. Holds full items; only ever exposes masked summaries through {@link makeVaultBridge}.
 *
 * It also owns the live lock model the vault design intends (ADR 0011/0023): the vault starts LOCKED, `unlock()`
 * opens a UI session (`unlockedUntil`) and a separate agent-access window (`agentExpiresAt`) that both expire on the
 * clock, and `lock()` closes them at once. The bridge's `while-unlocked` gate reads {@link unlockedForAgent} LIVE, so
 * an expired window re-locks on its own. The account default agent-access policy and per-item overrides live here too.
 */
export class InMemoryVault {
  readonly #items: VaultItem[]
  readonly #now: () => number
  #accountPolicy: AgentAccessPolicy
  /** Unix ms until which the UI is unlocked; 0 means locked. */
  #unlockedUntil = 0
  /** Unix ms until which the agent-access window is open; 0 means closed. Separate from the UI lock. */
  #agentExpiresAt = 0
  /** Records the ids actually filled, so a smoke/test can see the fill happened without a secret appearing. */
  readonly fills: { id: string; kind: 'login' | 'totp' | 'payment-pin' }[] = []
  /** Append-only agent-fill audit log (no secret). Read with {@link auditLog}. */
  readonly #audit: VaultFillEvent[] = []
  /** Append-only log of the vault operations paired phones asked for (no secret). Read with {@link remoteAuditLog}. */
  readonly #remoteAudit: VaultRemoteEvent[] = []
  /** Non-secret per-item times for the phone list (createdAt / lastUsedAt). Keyed by item id. */
  readonly #meta = new Map<string, { createdAt: number; lastUsedAt?: number }>()
  /** The phone-first login seam (set by the phone link); undefined => the vault cannot ask for a missing login. */
  #requester: LoginRequester | undefined
  /** The person's payment methods (ADR 0023, 0083): preferences only, main one first. Set by the phone link. */
  #payMethods: PayMethod[] = []

  /** The payment methods, main one first. No secret exists in them. */
  payMethods(): readonly PayMethod[] {
    return this.#payMethods
  }

  /** Replace the payment methods (the phone link checks and persists them). */
  setPayMethods(methods: readonly PayMethod[]): void {
    this.#payMethods = [...methods]
  }

  constructor(items: VaultItem[] = defaultVaultItems(), opts: InMemoryVaultOptions = {}) {
    this.#items = items
    this.#now = opts.now ?? Date.now
    this.#accountPolicy = opts.accountPolicy ?? 'while-unlocked'
    for (const item of items) this.#meta.set(item.id, opts.itemTimes?.(item.id) ?? { createdAt: this.#now() })
  }

  /** The non-secret times of one item (createdAt / lastUsedAt), for the daemon store. */
  itemTimes(id: string): { createdAt: number; lastUsedAt?: number } | undefined {
    const meta = this.#meta.get(id)
    return meta ? { ...meta } : undefined
  }

  // --- phone-first login seam (ADR 0011/0014/0047) -----------------------------------------------------------------

  /**
   * Wire the seam the engine uses to obtain a login the vault does not hold yet: when `fillLogin` finds no stored
   * credential bound to the page, it calls this to ask the user (the phone shows a login sheet), stores what the phone
   * sends straight into the vault, and resolves to the new item's id so the fill can continue. The phone link
   * (legacy-phone.ts) sets this. The secret goes phone->vault only; it never crosses to the AI.
   */
  setLoginRequester(fn: LoginRequester | undefined): void {
    this.#requester = fn
  }

  /** Ask the user for a login the vault lacks (phone-first), without waiting. Whether a request is now open. */
  requestLogin(ctx: { url: string }): boolean {
    return this.#requester ? this.#requester(ctx) : false
  }

  // --- phone-facing credential ops (secret stays here; only masked views cross the relay) -------------------------

  /**
   * Add or replace a login the user entered on the phone. The password (and optional TOTP seed) stay here; nothing is
   * echoed back. When a login for the same site + username already exists its secret is updated in place; otherwise a
   * fresh item is minted. Returns the item id so the caller (the login seam) can continue a fill against it. The item
   * gets the person's explicit `accessPolicy` when the phone sent one; otherwise none, so the account default applies
   * (normally `while-unlocked`: the agent fills it only while the vault is unlocked). Entering a login does not by
   * itself let it fill while the vault is locked.
   */
  upsertLogin(input: {
    site: string
    username: string
    password: string
    totpSecret?: string
    accessPolicy?: AgentAccessPolicy
  }): string {
    const existing = this.#items.find(
      (i): i is Extract<VaultItem, { kind: 'login' }> =>
        i.kind === 'login' && i.site === input.site && i.username === input.username,
    )
    if (existing) {
      existing.secret = {
        password: input.password,
        ...(input.totpSecret ? { totpSecret: input.totpSecret } : {}),
      }
      if (input.accessPolicy) existing.accessPolicy = input.accessPolicy
      const meta = this.#meta.get(existing.id)
      if (meta) meta.lastUsedAt = this.#now()
      return existing.id
    }
    const id = `vlt_${randomBytes(6).toString('hex')}`
    this.#items.push({
      id,
      kind: 'login',
      site: input.site,
      username: input.username,
      ...(input.accessPolicy ? { accessPolicy: input.accessPolicy } : {}),
      secret: { password: input.password, ...(input.totpSecret ? { totpSecret: input.totpSecret } : {}) },
    })
    this.#meta.set(id, { createdAt: this.#now() })
    return id
  }

  /** Edit a login's id/password from the phone's vault screen. Returns false for an unknown or non-login item. */
  setLogin(id: string, patch: { username?: string; password?: string }): boolean {
    const item = this.#items.find((i) => i.id === id)
    if (!item || item.kind !== 'login') return false
    if (patch.username !== undefined) item.username = patch.username
    if (patch.password !== undefined) item.secret = { ...item.secret, password: patch.password }
    return true
  }

  /** Delete an item by id. Returns whether one was removed. */
  delete(id: string): boolean {
    const i = this.#items.findIndex((x) => x.id === id)
    if (i < 0) return false
    this.#items.splice(i, 1)
    this.#meta.delete(id)
    return true
  }

  /**
   * Reveal one login's id + password FOR THE PHONE ONLY (never the AI). The gate (unlock check) lives at the caller
   * (legacy-phone.ts): this returns the secret so the already-trusted, paired phone can show it briefly. Marks the
   * item used. Returns undefined for an unknown or non-login item.
   */
  reveal(id: string): { username: string; password: string } | undefined {
    const item = this.#items.find((i) => i.id === id)
    if (!item || item.kind !== 'login') return undefined
    const meta = this.#meta.get(id)
    if (meta) meta.lastUsedAt = this.#now()
    return { username: item.username ?? '', password: item.secret.password }
  }

  /** The masked vault list the phone shows (ADR 0026): id / origin / username / times — never a password. */
  phoneEntries(): (VaultEntry & { name?: string })[] {
    return this.#items
      .filter((i) => i.kind === 'login')
      .map((i) => {
        const meta = this.#meta.get(i.id)
        const createdAt = new Date(meta?.createdAt ?? this.#now()).toISOString()
        return {
          id: i.id,
          origin: i.site ? `https://${i.site}` : '',
          username: i.username ?? '',
          createdAt,
          ...(meta?.lastUsedAt ? { lastUsedAt: new Date(meta.lastUsedAt).toISOString() } : {}),
          ...(i.label ? { name: i.label } : {}),
        }
      })
  }

  // --- lock model (the seam the desktop/phone drive) ---------------------------------------------------------------

  /**
   * Unlock the vault. Opens a UI session and an agent-access window that both expire on the clock. Default locked, so
   * this is an explicit call the desktop/phone make after the user authenticates; nothing auto-unlocks.
   */
  unlock(opts: UnlockOptions = {}): void {
    const now = this.#now()
    const ttl = opts.ttlMs ?? DEFAULT_UNLOCK_TTL_MS
    const agentTtl = opts.agentTtlMs ?? ttl
    this.#unlockedUntil = now + ttl
    this.#agentExpiresAt = now + agentTtl
  }

  /** Lock the vault at once: close both the UI session and the agent-access window. */
  lock(): void {
    this.#unlockedUntil = 0
    this.#agentExpiresAt = 0
  }

  /** Whether the UI is unlocked right now (the screen's lock), read live against the clock. */
  isUnlocked(): boolean {
    return this.#now() < this.#unlockedUntil
  }

  /** Whether the agent-access window is open right now — the state `while-unlocked` fills consult. Read live. */
  unlockedForAgent(): boolean {
    return this.#now() < this.#agentExpiresAt
  }

  // --- policy ------------------------------------------------------------------------------------------------------

  /** The account's default agent-access policy; per-item overrides win in {@link canAgentUse}. */
  accountPolicy(): AgentAccessPolicy {
    return this.#accountPolicy
  }

  /** Set the account default agent-access policy (the desktop/phone drive this from settings). */
  setAccountPolicy(policy: AgentAccessPolicy): void {
    this.#accountPolicy = policy
  }

  /** Set (or clear) a per-item override of the account default. Throws for an unknown id. */
  setItemPolicy(id: string, policy: AgentAccessPolicy | undefined): void {
    const item = this.find(id)
    if (!item) throw new Error(`No vault item ${id}`)
    if (policy === undefined) delete item.accessPolicy
    else item.accessPolicy = policy
  }

  /** The agent-fill audit log, in order. No secret appears in it. */
  auditLog(): readonly VaultFillEvent[] {
    return this.#audit
  }

  /** Record one phone-requested vault operation (ran or refused). No secret is recorded. */
  recordRemoteOp(event: Omit<VaultRemoteEvent, 'actor' | 'at'>): void {
    this.#remoteAudit.push({ actor: 'phone', ...event, at: this.#now() })
  }

  /** The phone-requested vault operations, in order. No secret appears in it. */
  remoteAuditLog(): readonly VaultRemoteEvent[] {
    return this.#remoteAudit
  }

  /** The masked view the AI may see (via @dool2/vault toAgentSummary). No secret field exists on the result. */
  summaries(): VaultItemSummary[] {
    // toAgentSummary returns the vault's own AgentItemSummary (id/kind/site?/username?/hasTotp/label?); the sandbox
    // bridge's VaultItemSummary is the narrower {id, site, username, hasTotp}. We down-project to it, defaulting the
    // optional site/username to '' — still no secret ever appears.
    return this.#items.map((item) => {
      const s = toAgentSummary(item)
      return { id: s.id, site: s.site ?? '', username: s.username ?? '', hasTotp: s.hasTotp }
    })
  }

  /** Find an item by its opaque id (daemon-side; the secret stays here). */
  find(id: string): VaultItem | undefined {
    return this.#items.find((i) => i.id === id)
  }

  /**
   * Every item, daemon-side only. Used for URL binding (which reads the non-secret `site`); these full items never
   * cross into the sandbox or the transcript — the bridge reads them here and types secrets straight into the page.
   */
  all(): readonly VaultItem[] {
    return this.#items
  }

  /**
   * Note that a fill happened (for inspection and the audit log); the secret is not recorded, only the id, the kind,
   * a masked non-secret label and the time. Appends one {@link VaultFillEvent}.
   */
  recordFill(id: string, kind: 'login' | 'totp' | 'payment-pin'): void {
    this.fills.push({ id, kind })
    const item = this.find(id)
    const masked = item ? (item.label ?? item.site ?? item.id) : id
    this.#audit.push({ actor: 'agent', id, kind, masked, at: this.#now() })
  }
}

/** A tiny seed so a fresh daemon has something to list. All values here are non-secret except the `secret` payloads. */
export function defaultVaultItems(): VaultItem[] {
  return [
    {
      id: 'vlt_naver',
      kind: 'login',
      site: 'naver.com',
      username: 'user@example.com',
      label: 'Naver',
      secret: { password: 'not-a-real-password', totpSecret: 'JBSWY3DPEHPK3PXP' },
    },
    {
      id: 'vlt_coupang',
      kind: 'login',
      site: 'coupang.com',
      username: 'shopper',
      label: 'Coupang',
      secret: { password: 'not-a-real-password' },
    },
  ]
}

/** The host of a url, or '' when it does not parse. Non-secret; used in tool results. */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** Build a PageFiller that types a value into a field by ref, preferring the secret-safe `fill` over `type`. */
function pageFiller(page: PageBridge): PageFiller {
  return {
    async fillField(ref: string, value: string): Promise<void> {
      if (page.fill) await page.fill(ref, value)
      else await page.type(ref, value)
    },
  }
}

const matches = (node: PageSnapshot['nodes'][number], re: RegExp): boolean =>
  re.test(node.name ?? '') || re.test(node.role)

// These heuristics match field labels in English only (ADR 0029 keeps code English). Site-specific names, including
// Korean ones, are the job of a site skill (skills/<id>), which pins the exact fields; this is the broad-hand fallback
// for a page no skill covered.

/**
 * Find the login fields on a page from its snapshot. Heuristic for v2 — a password field, plus a username/email field
 * that is not the password. A site skill will later pin exact fields; this is the broad-hand fallback.
 */
function findLoginFields(snapshot: PageSnapshot): LoginFieldTargets | undefined {
  const pw = snapshot.nodes.find((n) => matches(n, /pass(word)?|pwd/iu))
  if (!pw) return undefined
  const user = snapshot.nodes.find(
    (n) => n.ref !== pw.ref && matches(n, /e-?mail|user|login|\bid\b|textbox/iu),
  )
  return { passwordSelector: pw.ref, ...(user ? { usernameSelector: user.ref } : {}) }
}

/** Find a one-time-code / TOTP field on a page from its snapshot. */
function findTotpField(snapshot: PageSnapshot): string | undefined {
  return snapshot.nodes.find((n) => matches(n, /otp|totp|one-?time|\bcode\b|2fa|verification/iu))?.ref
}

/** Find the payment PIN / secure-keypad field on a page from its snapshot. */
function findPinField(snapshot: PageSnapshot): string | undefined {
  return snapshot.nodes.find((n) => matches(n, /\bpin\b|keypad/iu))?.ref
}

// --- site-skill field hints --------------------------------------------------
// A site skill (skills/<id>) may carry a `login` block that pins the exact fields for its site, including Korean
// label names that the English heuristic above cannot see. The hints are data, not secrets; the
// vault resolves them to a page ref here and types the secret into that ref. This is the preferred path; the heuristic
// stays as the broad-hand fallback for a page no skill covered (ADR 0045).

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Resolve one field hint to a page ref. A `selector` is used as-is (a snapshot ref, matched exactly when present, else
 * passed straight through as a CSS selector/ref). Otherwise the `name`/`role` hint matches a snapshot node by its
 * accessible name (substring, case-insensitive, Unicode so Korean matches) and/or its role.
 */
function resolveHint(snapshot: PageSnapshot, hint: LoginFieldHint): string | undefined {
  if (hint.selector !== undefined) {
    const byRef = snapshot.nodes.find((n) => n.ref === hint.selector)
    return byRef ? byRef.ref : hint.selector
  }
  const nameRe = hint.name !== undefined ? new RegExp(escapeRegExp(hint.name), 'iu') : undefined
  const roleRe = hint.role !== undefined ? new RegExp(`^${escapeRegExp(hint.role)}$`, 'iu') : undefined
  if (!nameRe && !roleRe) return undefined
  const node = snapshot.nodes.find((n) => {
    const nameOk = nameRe ? nameRe.test(n.name ?? '') : true
    const roleOk = roleRe ? roleRe.test(n.role) : true
    return nameOk && roleOk
  })
  return node?.ref
}

/** Build login field targets from a skill's `login` hints. Needs at least a resolvable password field. */
function loginTargetsFromHints(snapshot: PageSnapshot, login: LoginHints): LoginFieldTargets | undefined {
  if (!login.password) return undefined
  const passwordSelector = resolveHint(snapshot, login.password)
  if (passwordSelector === undefined) return undefined
  const usernameSelector = login.username ? resolveHint(snapshot, login.username) : undefined
  return { passwordSelector, ...(usernameSelector !== undefined ? { usernameSelector } : {}) }
}

/** The `login` hints of the best site skill that matches `url` (by URL glob) and carries a login block, if any. */
function skillLoginForUrl(skills: readonly SkillMeta[], url: string): LoginHints | undefined {
  if (!url) return undefined
  for (const scored of resolveSkills({ url }, skills as SkillMeta[])) {
    if (scored.skill.login) return scored.skill.login
  }
  return undefined
}

export interface VaultBridgeDeps {
  /** The page to fill secrets into (the real hidden browser, or a fake in tests). */
  page: PageBridge
  /** The current autonomy level, read at call time so the payment-PIN guard reflects the live session (ADR 0047). */
  level: () => AutonomyLevel
  /**
   * Site skills with optional `login` field hints. Read at call time so a freshly downloaded pack is seen. The bridge
   * picks the skill whose URL glob matches the tab and that carries a `login` block, and uses its hints to locate the
   * fields (Korean names included). Defaults to none — then the English heuristic is the only field-finder.
   */
  skills?: () => readonly SkillMeta[]
  /**
   * The account's default agent-access policy (ADR 0023/0047). A `never` item is never filled; `while-unlocked` needs
   * the vault unlocked; `always` fills regardless. A per-item policy overrides this. Read at call time so a settings
   * change is honored. Defaults to the live account policy held on the vault ({@link InMemoryVault.accountPolicy}).
   */
  accessPolicy?: () => AgentAccessPolicy
  /**
   * Whether the vault is unlocked for the agent right now. Read at call time (LIVE), so an unlock that expires
   * re-locks on its own. Defaults to the vault's live agent-access window ({@link InMemoryVault.unlockedForAgent}) —
   * which means DEFAULT LOCKED until the desktop/phone call {@link InMemoryVault.unlock}.
   */
  unlocked?: () => boolean
  /** Extra equivalent-domain groups for URL binding; the built-in Korean groups (ADR 0029) always apply. */
  urlBinding?: UrlBindingSettings
  /**
   * Report the login fields the vault located on the page, for the learn-by-watching recorder (ADR 0046). Carries
   * page refs / selectors only — the fields the vault typed into — never a secret value. Called after a successful
   * login/TOTP fill. Omitted -> nothing is reported.
   */
  onLoginFields?: (fields: { username?: string; password?: string; submit?: string; totp?: string }) => void
  /**
   * The phone-first login seam (ADR 0011/0014/0047): called by {@link VaultBridge.fillLogin} when the page has no
   * stored login bound to it, to ask the user for one (the phone shows a login sheet). Returns at once whether a
   * request is open; the fill then reports that to the model instead of waiting, and the fill itself happens in the
   * follow-up turn once the phone answered. Defaults to the vault's own requester ({@link InMemoryVault.requestLogin}),
   * which the phone link wires. The secret never crosses the AI.
   */
  requestLogin?: (ctx: { url: string }) => boolean
}

/**
 * Build the sandbox `vault` {@link VaultBridge} over an {@link InMemoryVault}. `listItems` returns masked summaries;
 * `fillLogin`/`fillTotp`/`fillPaymentPin` act by id and resolve to nothing. By construction there is no method that
 * returns a secret: each fill reads the secret daemon-side and types it into the page through the page bridge, so the
 * value never crosses into the sandbox or the transcript.
 */
export function makeVaultBridge(vault: InMemoryVault, deps: VaultBridgeDeps): VaultBridge {
  const { page } = deps
  const skills = (): readonly SkillMeta[] => deps.skills?.() ?? []
  // Default to the vault's LIVE state (ADR 0047): the account policy and the agent-access window held on the vault,
  // read at call time. So the default is locked until the desktop/phone unlock, and an expired unlock re-locks itself.
  const accessPolicy = (): AgentAccessPolicy => deps.accessPolicy?.() ?? vault.accountPolicy()
  const unlocked = (): boolean => deps.unlocked?.() ?? vault.unlockedForAgent()
  const urlBinding = deps.urlBinding ?? {}
  // Phone-first login: default to the vault's own requester, which the phone link wires. So just passing the same
  // vault to the phone link is enough to make a mid-task login sheet appear and the turn continue once answered.
  const requestLogin = (ctx: { url: string }): boolean =>
    deps.requestLogin ? deps.requestLogin(ctx) : vault.requestLogin(ctx)

  /**
   * The two gates every agent-triggered fill must pass, bound to the tab's REAL url (never one the AI claims):
   *  - URL binding: the item's site must match the tab host (http(s) only, equivalent-domains aware) — stops a page
   *    from coaxing out another site's login (threat T15/T22).
   *  - access policy: `never` refuses; `while-unlocked` needs the vault unlocked (ADR 0023/0047).
   * Throws (refuses) when either fails; the message says why. Never returns or logs a secret.
   */
  const assertFillAllowed = (item: VaultItem, tabUrl: string): void => {
    const site = item.site
    if (site === undefined || !urlMatchesSite(tabUrl, site, urlBinding)) {
      throw new Error(
        `Vault item ${item.id} is not bound to ${tabUrl || 'this page'} — a login fills only on its own site, over http(s).`,
      )
    }
    if (!canAgentUse(item, accessPolicy(), { unlocked: unlocked() })) {
      throw new Error(
        `Vault item ${item.id} may not be filled by the agent right now (access policy ${item.accessPolicy ?? accessPolicy()}).`,
      )
    }
  }

  return {
    async listItems(): Promise<VaultItemSummary[]> {
      return vault.summaries()
    },

    async payMethods(): Promise<PayMethodSummary[]> {
      return vault.payMethods().map((m, i) => ({
        id: m.id,
        title: payMethodTitle(m),
        detail: payMethodDetail(m),
        main: i === 0,
      }))
    },

    async fillLogin(id: string): Promise<void> {
      const snapshot = await page.snapshot()
      // URL binding (ADR spec): the item must be among the login items this tab's REAL url allows — http(s) only,
      // equivalent-domains aware — so a page cannot coax out another site's login (threat T15/T22).
      const allowed = findLoginItemsForUrl(snapshot.url, vault.all(), urlBinding)
      // The id the brain asked for when it is bound to this tab; otherwise a login that IS bound to this tab (e.g. the
      // one the person just entered on the phone, whose id the brain cannot know yet). Either way the item is one the
      // tab's real url allows, so a page still cannot coax out another site's login.
      const chosen = allowed.find((i) => i.id === id) ?? allowed.find((i) => i.kind === 'login')
      if (!chosen || chosen.kind !== 'login') {
        // Phone-first (ADR 0011/0014/0047): nothing the vault holds is bound to this page, so ask the person for the
        // login (the phone shows a sheet) — but do not wait here. The answer goes phone->vault only, and the phone link
        // starts a follow-up turn that fills it against the tab as it is then (URL binding re-checked there).
        const where = hostOf(snapshot.url) || 'this page'
        const asked = vault.find(id)
        const notBound =
          asked?.kind === 'login'
            ? `Vault item ${id} is not bound to ${snapshot.url || 'this page'} — a login fills only on its own site, over http(s). `
            : ''
        if (requestLogin({ url: snapshot.url })) {
          throw new Error(
            `${notBound}No saved login for ${where} yet. A login sheet is now open on the person's phone; what they enter goes straight into the vault (it never reaches you). When it is saved, this task continues in a new turn where vault.fillLogin can fill it. Until then you can end this turn, or try another way in.`,
          )
        }
        throw new Error(
          `${notBound}No saved login for ${where}, and no paired phone to ask for one. You can try another way in or come back once it is connected.`,
        )
      }
      id = chosen.id
      const item = chosen
      // Access policy: `never` refuses; `while-unlocked` needs the vault unlocked (ADR 0023/0047).
      if (!canAgentUse(item, accessPolicy(), { unlocked: unlocked() })) {
        throw new Error(
          `Vault item ${id} may not be filled by the agent right now (access policy ${item.accessPolicy ?? accessPolicy()}).`,
        )
      }
      // Prefer the matched site skill's field hints (Korean names included); fall back to the English heuristic.
      const login = skillLoginForUrl(skills(), snapshot.url)
      const targets =
        (login ? loginTargetsFromHints(snapshot, login) : undefined) ?? findLoginFields(snapshot)
      if (!targets) throw new Error(`No login fields found on ${snapshot.url} to fill ${id} into`)
      // @dool2/vault types username then password straight into the page; nothing flows back to the caller.
      await vaultFillLogin(item, pageFiller(page), targets)
      // Click the submit button when the skill pins one, so the login actually goes through. This is a sub-step of the
      // already-gated vault.fillLogin, so it is not separately reported to the autonomy gate (same note as page.fill).
      const submitRef = login?.submit ? resolveHint(snapshot, login.submit) : undefined
      if (submitRef !== undefined) await page.click(submitRef)
      // Report the located fields (refs only, no secret) to the learn-by-watching recorder, if one is listening.
      deps.onLoginFields?.({
        ...(targets.usernameSelector !== undefined ? { username: targets.usernameSelector } : {}),
        password: targets.passwordSelector,
        ...(submitRef !== undefined ? { submit: submitRef } : {}),
      })
      vault.recordFill(id, 'login')
    },

    async fillTotp(id: string): Promise<void> {
      const item = vault.find(id)
      if (!item || !canFillTotp(item)) throw new Error(`No TOTP for vault item ${id}`)
      const snapshot = await page.snapshot()
      // A TOTP is a login's second factor: same URL binding + access gate, bound to the real tab URL.
      assertFillAllowed(item, snapshot.url)
      // Prefer the site skill's totp hint; fall back to the English one-time-code heuristic.
      const login = skillLoginForUrl(skills(), snapshot.url)
      const selector =
        (login?.totp ? resolveHint(snapshot, login.totp) : undefined) ?? findTotpField(snapshot)
      if (!selector) throw new Error(`No one-time-code field found on ${snapshot.url} to fill ${id} into`)
      // @dool2/vault computes the code with computeTotp and types it; the AI never sees seed or code.
      await vaultFillTotp(item, pageFiller(page), selector)
      deps.onLoginFields?.({ totp: selector })
      vault.recordFill(id, 'totp')
    },

    async fillPaymentPin(id: string): Promise<void> {
      const item = vault.find(id)
      if (!item || item.kind !== 'payment-pin') throw new Error(`No payment-PIN vault item ${id}`)
      // Guard first (ADR 0047): refuse outside full-auto before even reading the page, so the refusal never depends on
      // a field being present. @dool2/vault fillPaymentPin re-checks this, so the guard is enforced in one place too.
      if (!paymentPinAvailable(item, deps.level())) {
        throw new Error('payment PIN is available only in full-auto (ADR 0047)')
      }
      const snapshot = await page.snapshot()
      const selector = findPinField(snapshot)
      if (!selector) throw new Error(`No secure-keypad field found on ${snapshot.url} to fill ${id} into`)
      const keypad: SecureKeypad = {
        async typePin(pin: string): Promise<void> {
          if (page.fill) await page.fill(selector, pin)
          else await page.type(selector, pin)
        },
      }
      await vaultFillPaymentPin(item, keypad, deps.level())
      vault.recordFill(id, 'payment-pin')
    },
  }
}
