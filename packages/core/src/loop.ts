// The brain-agnostic turn loop contract. Claude Code, Codex, and the pi fork all drive this same shape through a
// thin adapter (see @dool2/brains). The loop here defines the events a turn emits and the hooks a run can use;
// the real engine lives in the daemon, but the types are shared so every brain speaks the same language.

import type { ToolCall, ToolHandler, ToolResult } from './tools.js'

/** Events a brain streams during one turn, converted by each adapter into this common shape. */
export type TurnEvent =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  /**
   * The brain asked for a tool. `serviced` means the brain already ran the call itself through the handler it was
   * given (RunHandle.tools) — the subscription CLIs do this over their MCP connection — so the turn loop records it
   * for the transcript but must NOT run it again. When `serviced` is absent/false the turn loop runs the call (the
   * API-key and scripted brains end their round on a tool call and let the loop execute it and re-invoke).
   */
  | { kind: 'tool_call'; call: ToolCall; serviced?: boolean }
  /** What one request cost, when the brain reports it (ADR 0050). Emitted before the round's turn_end. */
  | { kind: 'usage'; usage: TokenUsage }
  | {
      kind: 'turn_end'
      stop: 'done' | 'tool' | 'error' | 'aborted'
      /** Why an 'error' stop happened, when the brain knows (e.g. the provider's rate limit or an exhausted quota). */
      reason?: TurnErrorReason
    }
  /**
   * A timing the brain measured, for the eval loop and the activity log (never shown as chat). Brains that do not
   * measure never emit it, and a turn loop that does not know it may skip it.
   */
  | { kind: 'metric'; metric: BrainMetric }

/**
 * One latency a brain measured. `ready`: the program started → it was ready to take a message (once per program
 * start). `first_token`: the message was handed over → the first streamed text, thinking or tool block. `request`: the
 * message was handed over → the program began the model request (its own overhead, without the model's latency).
 */
export interface BrainMetric {
  name: 'ready' | 'first_token' | 'request'
  ms: number
  /** `resident`: one program kept per conversation segment. `per_round`: a fresh program for every round. */
  mode: 'resident' | 'per_round'
  /** On `first_token` / `request`: the program was already running and ready when the message was handed over. */
  warm?: boolean
}

/** A known cause of a turn ending in error, so the daemon can tell the user what happened without retrying. */
export type TurnErrorReason = 'rate_limit' | 'quota' | 'auth' | 'network' | 'provider'

/** One transcript entry. `content` is always the plain text; the optional fields keep tool calls paired. */
export interface TurnMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  /** On an assistant entry: the tool calls the brain made in that reply, in order. */
  toolCalls?: ToolCall[]
  /** On a tool entry: the id of the call this is the result of. */
  toolCallId?: string
  /** On a tool entry: the tool failed. */
  isError?: boolean
  /** Images the entry carries (a screenshot). The engine drops them once sent (ADR 0050). */
  images?: MessageImage[]
}

/** Token counts of one request. `cacheRead`/`cacheWrite` are the prompt tokens read from / written to the cache. */
export interface TokenUsage {
  /** Prompt tokens read at full price (neither from nor into the cache). */
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

/** An image a message carries (a screenshot). The engine drops it once it was sent (ADR 0050). */
export interface MessageImage {
  mediaType: string
  /** base64 data. */
  data: string
}

/** One part of the system prompt. `cacheable` marks the end of the stable prefix the provider may cache. */
export interface SystemPart {
  text: string
  cacheable?: boolean
}

export interface TurnInput {
  /** The system prompt + skills already assembled for this turn. */
  system: string
  /**
   * The running transcript the adapter will map to the brain's own format. A brain that speaks native tool blocks
   * (the API-key path) pairs a tool entry with its call through `toolCalls` / `toolCallId` when they are present.
   */
  messages: TurnMessage[]
  /**
   * The same system prompt split into a stable prefix (persona, base rules, pinned instructions: cacheable) and the
   * parts that change per turn (matched skills). `system` is always their join; a brain that can mark a cache
   * breakpoint (the API brain) uses the parts, the others keep reading `system`.
   */
  systemParts?: SystemPart[]
  /**
   * The model for this one request, chosen by the engine per round (ADR 0049). Absent → the brain's own configured
   * model. A CLI brain passes it as its `--model` flag; an API brain sends it as the request's model.
   */
  model?: string
  /** How hard to think on this request. Absent → the brain's default. Brains that cannot set it ignore it. */
  effort?: 'low' | 'medium' | 'high'
}

/** How the daemon feeds tool results back and steers a run mid-turn. */
export interface RunHandle {
  /** Deliver the result of a tool the brain called. */
  toolResult(result: ToolResult): void
  /** Inject a message the user typed while the run was working (steering). */
  steer(text: string): void
  /** Queue a message to run once the current work would finish, inside the same turn. */
  followUp?(text: string): void
  /** Stop the run. */
  abort(): void
  /** Aborted when the turn is stopped, so a brain can cancel its own request or child process. */
  signal?: AbortSignal
  /**
   * Run a tool call and get its result, through the same sandbox + autonomy gate the turn loop uses. The daemon/engine
   * sets this; a brain that services its own tool calls (the subscription CLIs, over their MCP connection) runs them
   * through here so a `code` call still passes the gate and never sees a secret. Absent for brains that let the loop
   * run the tool (API-key, scripted).
   */
  tools?: ToolHandler
  /**
   * Offered by the turn loop to a brain that can hand a mid-turn message to the model itself (a resident CLI writes it
   * to the running program as a user line, so the model reads it at its next step). The brain registers a `deliver`
   * function while it runs and clears it (undefined) when its run ends; `deliver` returns false when it could not take
   * the message, and the loop then keeps it for its own steering path. Absent: steering rides on the loop's own path.
   */
  takeSteering?(deliver: ((text: string) => boolean) | undefined): void
}
