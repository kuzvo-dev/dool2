// The store app's settings rows, served by the v1-compat phone link (ADR 0083): the autonomy level (and the older
// app's auto-approve switch), payment methods, start over, the PC's name and "report a problem". The link verifies who
// asks; this module decides what each request may change. Anything that adds power or removes data needs a fresh,
// single-use signature by the paired phone's security-chip key (the link's chipRefusal, the same rule as the vault
// operations and the spending cap, ADR 0079). Lowering the level only takes power away and needs nothing.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AutonomyLevel } from '@dool2/core'
import type { PayMethod, PcToPhone, PhoneToPc } from '@dool2/protocol'
import { autoApproveSignText, levelSignText, payMethodsSignText, resetSignText } from '@dool2/protocol/link'
import { cleanPayMethod, MAX_PAY_METHODS } from '@dool2/protocol/pay-methods'
import type { Agentd } from './agentd.js'
import type { PhoneCopy } from './locales/phone.js'
import type { DaemonStore } from './store.js'
import type { InMemoryVault } from './vault.js'

/** A paired phone, as far as this module needs it. */
export interface SettingsPhone {
  id: string
  name: string
}

type Refusal = 'no-chip-key' | 'bad-signature' | undefined

/** What the phone link hands this module. */
export interface PhoneSettingsHost {
  agentd: Agentd
  copy: PhoneCopy
  store?: Pick<DaemonStore, 'setting' | 'saveSetting' | 'connected' | 'setConnected'> | undefined
  vault?: Pick<InMemoryVault, 'payMethods' | 'setPayMethods'> | undefined
  /** Check a chip signature over `text` (fresh, single-use, by this phone's chip key). */
  chipRefusal(phone: SettingsPhone, text: string, msg: { at?: unknown; sig?: unknown }): Promise<Refusal>
  reply(phone: SettingsPhone, body: PcToPhone): Promise<void>
  /** Resend the state to every phone (a new level, name or empty chat shows everywhere). */
  broadcastState(): Promise<void>
  /** Forget the conversation the phones show (start over). */
  clearConversation(): Promise<void>
  /** Forget the connected marks the person set (start over with services). */
  clearConnected(): void
  /** Where problem reports are kept on the PC. Omitted => reports cannot be kept. */
  reportDir?: string | undefined
  appVersion?: string | undefined
  now(): number
  log(line: string): void
}

const LEVEL_RANK: Record<AutonomyLevel, number> = { ask: 0, auto: 1, full: 2 }

/** A PC name: one plain line, 1–40 characters. */
const NAME_MAX = 40
/** Report limits (the phone's own trail is capped again here: it is not trusted). */
const TRAIL_MAX = 300
const NOTE_MAX = 500

export class PhoneSettings {
  readonly #h: PhoneSettingsHost
  #pcName: string
  #payMethods: PayMethod[]
  #payChoices: Record<string, string>

  constructor(host: PhoneSettingsHost, pcName: string) {
    this.#h = host
    this.#pcName = host.store?.setting<string>('pcName') ?? pcName
    this.#payMethods = host.store?.setting<PayMethod[]>('payMethods') ?? []
    this.#payChoices = host.store?.setting<Record<string, string>>('payChoices') ?? {}
    host.vault?.setPayMethods(this.#payMethods)
  }

  /** This PC's name as the phones show it. */
  get pcName(): string {
    return this.#pcName
  }

  /** The payment methods and per-site choices for the `profile` reply. No secret exists in them. */
  profileExtras(): { payMethods: PayMethod[]; payChoices: Record<string, string> } {
    return { payMethods: [...this.#payMethods], payChoices: { ...this.#payChoices } }
  }

  // --- autonomy level (ADR 0047, 0083) ----------------------------------------------------------------------------

  /**
   * `level`: lowering runs at once; raising needs the chip signature over the exact level. `full` still needs what
   * the daemon requires in code (a spending cap, the org's allowance, a paired phone).
   */
  async level(phone: SettingsPhone, msg: Extract<PhoneToPc, { kind: 'level' }>): Promise<void> {
    const want = msg.level
    if (want !== 'ask' && want !== 'auto' && want !== 'full') return this.#h.broadcastState()
    return this.#setLevel(phone, want, levelSignText(want, Number(msg.at)), msg)
  }

  /** The older app's auto-approve switch (ADR 0030 becomes level 2): on = `auto`, off = `ask`. */
  async autoApprove(phone: SettingsPhone, msg: Extract<PhoneToPc, { kind: 'auto-approve' }>): Promise<void> {
    const on = msg.on === true
    return this.#setLevel(phone, on ? 'auto' : 'ask', autoApproveSignText(on, Number(msg.at)), msg)
  }

  async #setLevel(
    phone: SettingsPhone,
    want: AutonomyLevel,
    text: string,
    msg: { at?: unknown; sig?: unknown },
  ): Promise<void> {
    const c = this.#h.copy
    const agentd = this.#h.agentd
    const reply = (ok: boolean, message: string) =>
      this.#h.reply(phone, { kind: 'signed-result', op: 'level', ok, message })
    if (LEVEL_RANK[want] > LEVEL_RANK[agentd.level]) {
      const refusal = await this.#h.chipRefusal(phone, text, msg)
      if (refusal) {
        await reply(false, refusal === 'no-chip-key' ? c.needsChipKey : c.badSignature)
        return this.#h.broadcastState()
      }
    }
    const r = want === 'full' ? agentd.setFullAutoVerified() : agentd.setLevel(want)
    this.#h.log(`v1 phone level ${want}: ${r.ok ? 'set' : r.reason} (${phone.name})`)
    await reply(r.ok, r.ok ? c.levelSet(r.level) : r.reason === 'no-cap' ? c.levelNeedsCap : c.levelRefused)
    return this.#h.broadcastState()
  }

  // --- payment methods (ADR 0023, 0083) -----------------------------------------------------------------------------

  /** `pay-methods-set`: replace the list, chip-signed over the exact list the phone sent. */
  async payMethodsSet(
    phone: SettingsPhone,
    msg: Extract<PhoneToPc, { kind: 'pay-methods-set' }>,
  ): Promise<void> {
    const c = this.#h.copy
    const reply = (ok: boolean, message: string) =>
      this.#h.reply(phone, { kind: 'signed-result', op: 'pay-methods', ok, message })
    const raw = Array.isArray(msg.methods) ? msg.methods : []
    const refusal = await this.#h.chipRefusal(phone, payMethodsSignText(msg.methods, Number(msg.at)), msg)
    if (refusal) {
      await reply(false, refusal === 'no-chip-key' ? c.needsChipKey : c.badSignature)
      return this.#sendProfile(phone)
    }
    if (raw.length > MAX_PAY_METHODS) {
      await reply(false, c.payTooMany(MAX_PAY_METHODS))
      return this.#sendProfile(phone)
    }
    const now = new Date(this.#h.now()).toISOString()
    const clean: PayMethod[] = []
    for (const [i, m] of raw.entries()) {
      const r = cleanPayMethod(m, `pm${this.#h.now().toString(36)}${i}`, now, c.lang)
      if (typeof r === 'string') {
        await reply(false, r)
        return this.#sendProfile(phone)
      }
      clean.push(r)
    }
    this.#payMethods = clean
    this.#h.store?.saveSetting('payMethods', clean)
    this.#h.vault?.setPayMethods(clean)
    await reply(true, c.paySaved)
    return this.#sendProfile(phone)
  }

  /** `pay-choice-forget`: drop the method remembered for one site. Only takes something away. */
  async payChoiceForget(
    phone: SettingsPhone,
    msg: Extract<PhoneToPc, { kind: 'pay-choice-forget' }>,
  ): Promise<void> {
    const host = String(msg.host ?? '').slice(0, 200)
    if (host && Object.hasOwn(this.#payChoices, host)) {
      delete this.#payChoices[host]
      this.#h.store?.saveSetting('payChoices', this.#payChoices)
    }
    return this.#sendProfile(phone)
  }

  /** The profile reply carries only these here; the link merges "my info" in its own `profile` handler. */
  #sendProfile(phone: SettingsPhone): Promise<void> {
    return this.#h.reply(phone, { kind: 'profile', have: {}, missing: [], ...this.profileExtras() })
  }

  // --- start over (ADR 0083) ----------------------------------------------------------------------------------------

  /**
   * `reset`: chip-signed. Stops everything first (the big stop), then forgets the phone conversation and every memory
   * line; with `services` also the connected marks. The vault, the phone pairing, routines, the level and the spending
   * cap stay: those are the person's keys and settings, not what Dool2 learned.
   */
  async reset(phone: SettingsPhone, msg: Extract<PhoneToPc, { kind: 'reset' }>): Promise<void> {
    const c = this.#h.copy
    const services = msg.services === true
    const refusal = await this.#h.chipRefusal(phone, resetSignText(Number(msg.at), services), msg)
    if (refusal) {
      return this.#h.reply(phone, {
        kind: 'reset-done',
        ok: false,
        message: refusal === 'no-chip-key' ? c.needsChipKey : c.badSignature,
      })
    }
    const agentd = this.#h.agentd
    agentd.stopAll()
    let forgotten = 0
    for (const entry of agentd.memory()) if (agentd.forget(entry.id)) forgotten++
    await this.#h.clearConversation()
    if (services) this.#h.clearConnected()
    this.#payChoices = {}
    this.#h.store?.saveSetting('payChoices', undefined)
    this.#h.log(
      `v1 phone reset: ${forgotten} memory lines${services ? ', connected marks' : ''} (${phone.name})`,
    )
    await this.#h.reply(phone, { kind: 'reset-done', ok: true, message: c.resetDone(services) })
    return this.#h.broadcastState()
  }

  // --- the PC's name, a problem report ------------------------------------------------------------------------------

  /** `rename-pc`: one plain line; every phone sees the new name. */
  async rename(_phone: SettingsPhone, msg: Extract<PhoneToPc, { kind: 'rename-pc' }>): Promise<void> {
    const name = String(msg.name ?? '')
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NAME_MAX)
    if (!name) return this.#h.broadcastState()
    this.#pcName = name
    this.#h.store?.saveSetting('pcName', name)
    return this.#h.broadcastState()
  }

  /**
   * `report`: keep what the person wrote and the app's own trail (what was pressed, which signals came, when) as one
   * file on the PC, with the PC's side (level, app version, how many approvals and cards wait). No conversation text,
   * no typed value, no secret. The file stays on this PC; the phone is told where, so the person can send it.
   */
  async report(phone: SettingsPhone, msg: Extract<PhoneToPc, { kind: 'report' }>): Promise<void> {
    const c = this.#h.copy
    const dir = this.#h.reportDir
    if (!dir) return this.#h.reply(phone, { kind: 'reported', ok: false, message: c.reportUnavailable })
    const trail = (Array.isArray(msg.trail) ? msg.trail : [])
      .slice(-TRAIL_MAX)
      .filter((t) => t && typeof t.at === 'number' && typeof t.what === 'string')
      .map((t) => ({ at: t.at, what: t.what.slice(0, 200) }))
    const now = this.#h.now()
    const agentd = this.#h.agentd
    const report = {
      at: new Date(now).toISOString(),
      phone: phone.name,
      ...(typeof msg.note === 'string' && msg.note.trim()
        ? { note: msg.note.trim().slice(0, NOTE_MAX) }
        : {}),
      ...(typeof msg.app === 'string' ? { app: msg.app.slice(0, 200) } : {}),
      pc: {
        ...(this.#h.appVersion ? { version: this.#h.appVersion } : {}),
        platform: process.platform,
        level: agentd.level,
        running: agentd.running,
        approvals: agentd.pending().length,
        asks: agentd.asks().length,
        handoffs: agentd.handoff.active().length,
      },
      trail,
    }
    const file = join(dir, `report-${new Date(now).toISOString().replace(/[:.]/g, '-')}.json`)
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
    } catch (err) {
      this.#h.log(`v1 phone report could not be kept: ${(err as Error).message}`)
      return this.#h.reply(phone, { kind: 'reported', ok: false, message: c.reportUnavailable })
    }
    this.#h.log(`v1 phone report kept: ${file}`)
    return this.#h.reply(phone, { kind: 'reported', ok: true, message: c.reportKept(file) })
  }
}
