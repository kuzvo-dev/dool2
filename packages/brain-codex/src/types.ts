import type { CliBrainBaseOptions } from '@dool2/brain-cli-util'
import type { CodexPolicyViolation } from './parse.js'

/** Options for the Codex brain. All process wiring is injectable (see CliBrainBaseOptions) so tests mock it. */
export interface CodexBrainOptions extends CliBrainBaseOptions {
  /** Report a built-in shell / file / web event (the turn is aborted). Defaults to a content-free console warning. */
  onPolicyViolation?: (v: CodexPolicyViolation) => void
}
