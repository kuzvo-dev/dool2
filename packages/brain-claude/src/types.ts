import type { CliBrainBaseOptions } from '@dool2/brain-cli-util'

/** Options for the Claude Code brain. All process wiring is injectable (see CliBrainBaseOptions) so tests mock it. */
export interface ClaudeBrainOptions extends CliBrainBaseOptions {
  /**
   * Keep one Claude Code program per conversation segment and feed it each message (ADR 0054). Default on whenever the
   * turn has Dool2 tools. `false` goes back to a fresh program per round (the fallback, also DOOL2_CLAUDE_RESIDENT=0).
   */
  resident?: boolean
  /** How long a resident program may sit without a message before it is ended. Default 30 minutes. */
  idleMs?: number
  /** Clock for the latency metrics (ms); injected in tests. */
  now?: () => number
}
