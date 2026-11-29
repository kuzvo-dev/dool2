import type { CliBrainBaseOptions } from '@dool2/brain-cli-util'
import type { CodexPolicyViolation } from './parse.js'
import type { CodexSessionOptions } from './session.js'

/** Options for the Codex brain. All process wiring is injectable (see CliBrainBaseOptions) so tests mock it. */
export interface CodexBrainOptions extends CliBrainBaseOptions {
  /** Report a built-in shell / file / web event (the turn is aborted). Defaults to a content-free console warning. */
  onPolicyViolation?: (v: CodexPolicyViolation) => void
  /**
   * Keep one `codex app-server` per conversation segment and run each message as a turn on its thread (default on
   * whenever the turn has Dool2 tools). `false` goes back to one `codex exec --json` per round (the fallback, also
   * DOOL2_CODEX_RESIDENT=0).
   */
  resident?: boolean
  /** How long a resident program may sit without a message before it is ended. Default 30 minutes. */
  idleMs?: number
  /** Clock for the latency metrics (ms); injected in tests. */
  now?: () => number
  /**
   * Dool2's copy of Codex's model catalog with only plain tools (catalog.ts). Set by the brain before each program;
   * tests set it by hand.
   */
  catalogPath?: string
  /**
   * Write Dool2's catalog for this binary and return its path (default: from `codex debug models`). A failure means
   * Codex is not started (fail closed).
   */
  catalog?: (bin: string) => Promise<string>
  /** Start as a copy of another resident thread (a `work` sub-agent, ADR 0076). Set by `subAgent()`, not by hand. */
  forkFrom?: CodexForkPoint
  /** Per-thread config from the program's own effective config (see CodexSessionOptions). */
  threadConfig?: CodexSessionOptions['threadConfig']
  /** A check on every started thread (see CodexSessionOptions). */
  checkThread?: CodexSessionOptions['checkThread']
}

/** Where a resident thread stands, for a fork. */
export interface CodexForkPoint {
  threadId: string
  seen: readonly string[]
}
