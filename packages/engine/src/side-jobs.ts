// Side jobs (ADR 0051): short model calls around the work — the finish-check judge, the task contract, the
// compaction summary, the auto-approve review. They run on the small model of the brain the person already uses
// (the same CLI with a small `--model`, or the API brain with a small request model), with no tools and low effort,
// and never inside the conversation the person sees.

import type { Brain } from '@dool2/brains'
import type { RunHandle, TurnInput } from '@dool2/core'
import { type ModelRole, modelForRole } from './models.js'

export interface SideJobRequest {
  role: ModelRole
  /** The side job's own instructions (not Dool2's persona). */
  system: string
  /** The text to judge / summarize / turn into a contract. */
  prompt: string
  signal?: AbortSignal
}

export interface SideJobs {
  /** Run one side job and return its text. Throws when the brain errors on both the small and the chosen model. */
  ask(req: SideJobRequest): Promise<string>
}

export interface SideJobOptions {
  /** The model the person chose for this brain (undefined → the brain's default). */
  model?: string
}

/** Side jobs on `brain`, routed by role through the model profile. */
export function createSideJobs(brain: Brain, opts: SideJobOptions = {}): SideJobs {
  return {
    async ask(req) {
      const model = modelForRole(brain.id, opts.model, req.role)
      try {
        return await runOnce(brain, req, model)
      } catch (err) {
        // The small model may be missing from this install or account: fall back to the chosen model once.
        if (model === opts.model || req.signal?.aborted) throw err
        return runOnce(brain, req, opts.model)
      }
    },
  }
}

async function runOnce(brain: Brain, req: SideJobRequest, model: string | undefined): Promise<string> {
  const input: TurnInput = {
    system: req.system,
    messages: [{ role: 'user', content: req.prompt }],
    effort: 'low',
    ...(model !== undefined ? { model } : {}),
  }
  // No `tools` on the handle: a CLI brain attaches no tool server, so the side job cannot act.
  const handle: RunHandle = {
    toolResult() {},
    steer() {},
    abort() {},
    ...(req.signal ? { signal: req.signal } : {}),
  }
  let text = ''
  for await (const event of brain.run(input, handle)) {
    if (req.signal?.aborted) throw new Error('side job aborted')
    if (event.kind === 'text') text += event.text
    if (event.kind === 'turn_end' && event.stop === 'error') throw new Error(`side job failed (${req.role})`)
  }
  return text.trim()
}

/** Pull the first JSON object out of a model's reply (it may wrap it in prose or a code fence). */
export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const v = JSON.parse(text.slice(start, end + 1)) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
