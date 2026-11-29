// Model profiles and role routing (ADR 0050, ADR 0051): one table for what differs per brain and model, so the engine
// has no per-model `if`s. Keyed by brain id (`claude`) or brain and model (`pi:claude-sonnet-5-5`); a more specific
// key overrides only the fields it names. Add an entry only where a difference is known, with the reason next to it.

import type { BrainId } from '@dool2/brains'

export interface ModelProfile {
  /** The context window in tokens. Compaction starts at ~85% of it. */
  contextWindow: number
  /**
   * The small model side jobs (judge, summarize, review) run on, passed per request: the CLI's own `--model` for a
   * subscription CLI, the request's model for the API brain. Absent → side jobs stay on the chosen model.
   */
  smallModel?: string
}

/** Used when neither the brain nor the model has an entry: a window every current brain has at least. */
export const DEFAULT_PROFILE: ModelProfile = { contextWindow: 128_000 }

export const MODEL_PROFILES: Record<string, Partial<ModelProfile>> = {
  // Claude Code: 200K-token window; it takes a model per run, and `haiku` answers short judging prompts in seconds
  // (v1 ADR 0037 measured the judge on the chosen model at 10-20 s).
  claude: { contextWindow: 200_000, smallModel: 'haiku' },
  // Codex: at least a 272K-token input window. Its small model is the catalog's fast one: `gpt-6-luna` ("Fast and
  // affordable model for easier tasks") is listed by codex-cli 0.172.0's `model/list` and `debug models`, as it was in
  // the version v1 pinned (v1 ADR 0037). A side job that fails on it is retried once on the chosen model, so a newer
  // catalog cannot break it.
  codex: { contextWindow: 272_000, smallModel: 'gpt-6-luna' },
  // The API-key brain defaults to Anthropic. The small model is keyed by the model the user chose, inside the same
  // provider (their key works for it).
  pi: { contextWindow: 200_000 },
  'pi:claude-sonnet-5-5': { smallModel: 'claude-haiku-5-5' },
  'pi:claude-opus-5-5': { smallModel: 'claude-haiku-5-5' },
  'pi:gpt-5.6': { contextWindow: 272_000, smallModel: 'gpt-5.4-mini' },
}

/** The profile for a brain and (optionally) the model it runs: default, then the brain entry, then brain:model. */
export function profileFor(brain: BrainId | string, model?: string): ModelProfile {
  const out: ModelProfile = { ...DEFAULT_PROFILE }
  Object.assign(out, MODEL_PROFILES[brain] ?? {})
  if (model) Object.assign(out, MODEL_PROFILES[`${brain}:${model}`] ?? {})
  return out
}

/**
 * What a model call is for.
 * - chat / work: the person's conversation and the work itself — the model the person chose.
 * - judge (finish check, task contract), summarize (compaction), review (auto-approve review): short text in, short
 *   text or JSON out — the small model.
 * - explore: a read-only explore sub-agent (ADR 0062) — the small model.
 */
export type ModelRole = 'chat' | 'work' | 'judge' | 'summarize' | 'review' | 'explore'

export const SIDE_ROLES: readonly ModelRole[] = ['judge', 'summarize', 'review']

/** The model for a role, or undefined for "the brain's own configured model". */
export function modelForRole(
  brain: BrainId | string,
  chosen: string | undefined,
  role: ModelRole,
): string | undefined {
  if (!SIDE_ROLES.includes(role) && role !== 'explore') return chosen
  return profileFor(brain, chosen).smallModel ?? chosen
}
