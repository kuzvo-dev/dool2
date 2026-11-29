// Which AI the person can pick in the app, and a brain that can be switched without restarting the daemon (ADR 0067).
//
// The settings screen lists the official programs installed on this computer (Claude Code; Codex as experimental),
// the API-key path and the offline demo, each with its state, so the person picks one by tapping it: no terminal, no
// environment variables. Detection only looks for the binary and runs the program's own cheap sign-in check (ready()),
// never a paid turn. The daemon keeps one SwitchableBrain, so a new choice applies from the next message while the
// browser, the vault and pending approvals stay as they are.

import { which as defaultWhich, type WhichFn } from '@dool2/brain-cli-util'
import type { Brain, BrainId } from '@dool2/brains'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { type BrainChoice, type BrainConfig, type ChooseBrainDeps, chooseBrain } from './brain-config.js'

/** What the settings screen knows about one choice. */
export type BrainState =
  /** Installed and signed in (or, for the API path, a key is saved; for the demo, always). */
  | 'ready'
  /** Installed but not signed in: the program's own sign-in is needed first. */
  | 'signed-out'
  /** Not installed on this computer. */
  | 'missing'
  /** The API path without a saved key. */
  | 'needs-key'

export interface BrainOption {
  id: BrainChoice
  state: BrainState
  /** Shown with a note: Codex keeps a built-in command tool that cannot be fully switched off. */
  experimental?: boolean
}

/** The order the screen lists them in, and the order `auto` picks from. */
export const BRAIN_ORDER: readonly BrainChoice[] = ['claude', 'codex', 'pi', 'demo']

const BINARY: Partial<Record<BrainChoice, string>> = { claude: 'claude', codex: 'codex' }

export interface DetectDeps extends ChooseBrainDeps {
  which?: WhichFn
  /** Whether an API key is saved (the key itself never comes here). */
  hasApiKey?: boolean
}

/** Look at this computer: which choices are installed and signed in. Never runs a paid turn. */
export async function detectBrains(deps: DetectDeps = {}): Promise<BrainOption[]> {
  const find = deps.which ?? defaultWhich
  const out: BrainOption[] = []
  for (const id of BRAIN_ORDER) {
    if (id === 'demo') {
      out.push({ id, state: 'ready' })
      continue
    }
    if (id === 'pi') {
      out.push({ id, state: deps.hasApiKey ? 'ready' : 'needs-key' })
      continue
    }
    const bin = BINARY[id]
    const path = bin ? await find(bin).catch(() => undefined) : undefined
    if (!path) {
      out.push({ id, state: 'missing', ...(id === 'codex' ? { experimental: true } : {}) })
      continue
    }
    let ready = false
    try {
      ready = await chooseBrain(
        { brain: id, experimental: true },
        { ...deps, which: async () => path },
      ).ready()
    } catch {
      ready = false
    }
    out.push({ id, state: ready ? 'ready' : 'signed-out', ...(id === 'codex' ? { experimental: true } : {}) })
  }
  return out
}

/**
 * The choice to start with: the saved one while it is still ready, else Claude Code when it is ready, else the demo.
 * Codex is experimental and the API path needs a key, so neither is picked without the person choosing it.
 */
export function pickBrain(options: readonly BrainOption[], saved?: BrainChoice): BrainChoice {
  const ready = (id: BrainChoice): boolean => options.some((o) => o.id === id && o.state === 'ready')
  if (saved && ready(saved)) return saved
  if (ready('claude')) return 'claude'
  return 'demo'
}

/** A brain whose runner can be swapped between turns. The daemon holds one; the settings screen swaps what is in it. */
export class SwitchableBrain implements Brain {
  #brain: Brain
  #choice: BrainChoice

  constructor(brain: Brain, choice: BrainChoice) {
    this.#brain = brain
    this.#choice = choice
  }

  get id(): BrainId {
    return this.#brain.id
  }

  get label(): string {
    return this.#brain.label
  }

  /** Which choice runs now. */
  get choice(): BrainChoice {
    return this.#choice
  }

  /** Whether a real AI runs now (not the offline demo): the finish check and side jobs need one. */
  get real(): boolean {
    return this.#choice !== 'demo'
  }

  ready(): Promise<boolean> {
    return this.#brain.ready()
  }

  run(input: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent> {
    return this.#brain.run(input, handle)
  }

  /** A sub-agent's own brain from whichever runner is in now (ADR 0076). Without one, the sub-agent runs on this. */
  subAgent(opts: { kind: 'explore' | 'work' }): Brain {
    return this.#brain.subAgent?.(opts) ?? this
  }

  /** Start the runner that is in now ahead of the next message (ADR 0073). */
  async prewarm(input: { system: string }): Promise<void> {
    await this.#brain.prewarm?.(input)
  }

  /** Swap the runner. The old one is closed (a resident program ends); the next message uses the new one. */
  async set(brain: Brain, choice: BrainChoice): Promise<void> {
    const old = this.#brain
    this.#brain = brain
    this.#choice = choice
    if (old !== brain) await old.close?.()
  }

  async close(): Promise<void> {
    await this.#brain.close?.()
  }
}

/** Build the brain for a choice, as the settings screen asks for it. Codex is built with its experimental opt-in. */
export function brainFor(
  choice: BrainChoice,
  config: Omit<BrainConfig, 'brain'> = {},
  deps: ChooseBrainDeps = {},
): Brain {
  return chooseBrain(
    { ...config, brain: choice, ...(choice === 'codex' ? { experimental: true } : {}) },
    deps,
  )
}
