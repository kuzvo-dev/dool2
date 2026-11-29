// A brain is one AI runner (Claude Code, Codex, or the pi fork). Each is a thin adapter that converts its own
// stream into the shared TurnEvent shape (see @dool2/core). The daemon owns the tools, the skills, and the
// autonomy gate; a brain only turns a TurnInput into a stream of events and accepts tool results back.

import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'

export type BrainId = 'claude' | 'codex' | 'pi'

export interface Brain {
  readonly id: BrainId
  /** Human label, e.g. "Claude Code". */
  readonly label: string
  /** Whether this brain is installed and signed in right now. */
  ready(): Promise<boolean>
  /**
   * Run one turn. Returns an async iterable of events; the handle lets the daemon feed tool results and steer.
   * The adapter never sees secrets and never decides what may act — that is the gate's job.
   */
  run(input: TurnInput, handle: RunHandle): AsyncIterable<TurnEvent>
  /**
   * End anything the brain keeps between turns (a resident CLI program and its tool server). Optional: stateless
   * brains have nothing to end. The daemon calls it when it stops; the brain may still run turns afterwards.
   */
  close?(): Promise<void>
  /**
   * A brain of its own for one sub-agent (ADR 0062, 0076): a separate session with its own tool server, which the
   * caller closes when the sub-agent ends. `work` continues a copy of this brain's current conversation where the
   * brain can (the resident Claude program forks its session, so the cached prefix is reused); `explore` starts
   * fresh. Optional: without it, sub-agents run on this brain.
   */
  subAgent?(opts: { kind: 'explore' | 'work' }): Brain
  /**
   * Start what the first turn would start (the resident Claude program and its tool server), so the next message
   * skips the start-up (ADR 0073). `system` is the system prompt the next turn will carry; a different one restarts
   * as usual. Optional and best effort: it never fails, and a brain with nothing to start ignores it.
   */
  prewarm?(input: { system: string }): Promise<void>
}
