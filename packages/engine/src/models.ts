// Model profiles (ADR 0050): one table for what differs per brain and model, so the engine has no per-model `if`s.
// Keyed by brain id (`claude`) or brain and model (`claude:opus`); a more specific key overrides only the fields it
// names. Add an entry only where a difference is known, with the reason next to it.

import type { BrainId } from '@dool2/brains'

export interface ModelProfile {
  /** The context window in tokens. Compaction starts at ~85% of it. */
  contextWindow: number
}

/** Used when neither the brain nor the model has an entry: a window every current brain has at least. */
export const DEFAULT_PROFILE: ModelProfile = { contextWindow: 128_000 }

export const MODEL_PROFILES: Record<string, Partial<ModelProfile>> = {
  // Claude Code and the Anthropic API: 200K-token window on the standard tier.
  claude: { contextWindow: 200_000 },
  // Codex: the models it runs have at least a 272K-token input window.
  codex: { contextWindow: 272_000 },
  // The API-key brain defaults to Anthropic (brain-pi's default provider).
  pi: { contextWindow: 200_000 },
}

/** The profile for a brain and (optionally) the model it runs: default, then the brain entry, then brain:model. */
export function profileFor(brain: BrainId | string, model?: string): ModelProfile {
  const out: ModelProfile = { ...DEFAULT_PROFILE }
  Object.assign(out, MODEL_PROFILES[brain] ?? {})
  if (model) Object.assign(out, MODEL_PROFILES[`${brain}:${model}`] ?? {})
  return out
}
