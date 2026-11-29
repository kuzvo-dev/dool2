// The person's AI choice in the desktop app (ADR 0067), saved in the data folder so it survives a restart. The choice
// is plain; an API key is sealed with the OS keychain (Electron safeStorage, injected as seal/open) before it is
// written, and never sent to the window: the screen only learns whether one is saved. No electron import here, so it
// stays unit-testable.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type BrainChoice,
  type BrainOption,
  brainFor,
  detectBrains,
  pickBrain,
  SwitchableBrain,
} from '@dool2/agentd'
import type { Brain } from '@dool2/brains'

/** Seal/open an API key with the OS keychain. */
export interface KeySealer {
  available(): boolean
  seal(plain: string): string
  open(sealed: string): string
}

interface Saved {
  brain?: BrainChoice
  /** The API key, sealed by the OS keychain (base64). */
  apiKey?: string
}

/** What the settings screen shows: the current choice and every option with its state. No key, ever. */
export interface BrainScreen {
  current: BrainChoice
  options: BrainOption[]
}

/** Why a choice was not taken, for the screen to word from its locale file. */
export type SetBrainError = 'needs-key' | 'not-ready' | 'no-keychain'

export interface BrainSettingsOptions {
  dataDir: string
  sealer: KeySealer
  /** Injected detection (tests, smoke). Default: look at this computer. */
  detect?: (hasApiKey: boolean) => Promise<BrainOption[]>
  /** Injected builder (tests). Default: brainFor. */
  build?: (choice: BrainChoice, apiKey?: string) => Brain
}

/** The saved choice, the live switchable brain, and the screen's view of both. */
export class BrainSettings {
  readonly #o: BrainSettingsOptions
  readonly #file: string
  #saved: Saved
  #brain: SwitchableBrain | undefined
  #options: BrainOption[] = []

  constructor(opts: BrainSettingsOptions) {
    this.#o = opts
    this.#file = join(opts.dataDir, 'desktop', 'brain.json')
    this.#saved = readSaved(this.#file)
  }

  #key(): string | undefined {
    if (!this.#saved.apiKey || !this.#o.sealer.available()) return undefined
    try {
      return this.#o.sealer.open(this.#saved.apiKey)
    } catch {
      return undefined
    }
  }

  #build(choice: BrainChoice): Brain {
    const key = choice === 'pi' ? this.#key() : undefined
    return this.#o.build ? this.#o.build(choice, key) : brainFor(choice, key ? { apiKey: key } : {})
  }

  async #detect(): Promise<BrainOption[]> {
    const hasKey = this.#key() !== undefined
    this.#options = await (this.#o.detect ?? ((k) => detectBrains({ hasApiKey: k })))(hasKey)
    return this.#options
  }

  /** Detect, pick (the saved choice while it is ready, else Claude Code, else the demo) and build the brain. */
  async start(): Promise<SwitchableBrain> {
    const options = await this.#detect()
    const choice = pickBrain(options, this.#saved.brain)
    this.#brain = new SwitchableBrain(this.#build(choice), choice)
    return this.#brain
  }

  /** The screen: look at the computer again (the person may have just installed or signed in). */
  async screen(): Promise<BrainScreen> {
    const options = await this.#detect()
    return { current: this.#brain?.choice ?? 'demo', options }
  }

  /** Take the person's choice (and, for the API path, a new key). Applies from the next message. */
  async choose(
    choice: BrainChoice,
    apiKey?: string,
  ): Promise<{ ok: true } | { ok: false; error: SetBrainError }> {
    if (!this.#brain) throw new Error('BrainSettings.start() first')
    const key = apiKey?.trim()
    if (key) {
      if (!this.#o.sealer.available()) return { ok: false, error: 'no-keychain' }
      this.#saved = { ...this.#saved, apiKey: this.#o.sealer.seal(key) }
      this.#write()
    }
    const options = await this.#detect()
    const option = options.find((o) => o.id === choice)
    if (choice === 'pi' && option?.state !== 'ready') return { ok: false, error: 'needs-key' }
    if (option?.state !== 'ready') return { ok: false, error: 'not-ready' }
    await this.#brain.set(this.#build(choice), choice)
    this.#saved = { ...this.#saved, brain: choice }
    this.#write()
    return { ok: true }
  }

  #write(): void {
    mkdirSync(dirname(this.#file), { recursive: true })
    writeFileSync(this.#file, JSON.stringify(this.#saved), { mode: 0o600 })
  }
}

function readSaved(file: string): Saved {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Saved
    return typeof s === 'object' && s ? s : {}
  } catch {
    return {}
  }
}
