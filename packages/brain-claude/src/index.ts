export {
  buildClaudeArgs,
  buildClaudeStdin,
  CLAUDE_BINARY,
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_ISOLATION_FLAGS,
  CLAUDE_STREAM_FLAGS,
} from './args.js'
export { claudeLoggedIn, createClaudeBrain } from './brain.js'
export { makeClaudeParser } from './parse.js'
export { ResidentClaude, unseenMessages } from './resident.js'
export {
  ClaudeSession,
  type ClaudeSessionOptions,
  controlLine,
  DOOL2_TOOL_PREFIX,
  INTERRUPT_GRACE_MS,
  RESIDENT_IDLE_MS,
  userLine,
} from './session.js'
export type { ClaudeBrainOptions, ClaudeForkPoint } from './types.js'
