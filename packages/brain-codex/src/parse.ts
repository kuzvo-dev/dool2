// Convert Codex's `exec --json` event stream into the shared TurnEvent shape. Two wire shapes are accepted:
//
//   - Current builds print thread events: `{ type: 'thread.started' | 'turn.started' | 'item.started' |
//     'item.updated' | 'item.completed' | 'turn.completed' | 'turn.failed' | 'error', ... }`. An item carries
//     `{ id, type: 'agent_message' | 'reasoning' | 'mcp_tool_call' | 'command_execution' | 'file_change' |
//     'web_search' | 'todo_list' | 'collab_tool_call' | 'error', ... }`.
//   - Older builds print one EventMsg per line, wrapped as `{ id, msg: { type, ... } }` (or bare `{ type, ... }`):
//     `agent_message_delta`, `agent_reasoning_delta`, `agent_message`, `mcp_tool_call_begin`, `task_complete`,
//     `error`, `exec_command_begin`, `patch_apply_begin`, `web_search_begin`.
//
// Policy: Dool2 acts only through its own gated MCP tools. Codex's built-in shell, file-editing, web and sub-agent
// hands cannot all be switched off by flags (see args.ts), so any event showing Codex used one — or called a tool on
// an MCP server other than Dool2's — is a policy violation: it is reported and the turn ends with stop 'error'
// (the bridge then kills the child).
//
// v2 is one turn per run (like @dool2/brain-pi) when no MCP server is attached: a tool call ends the turn with stop
// 'tool'; the daemon runs it and calls run() again. With MCP attached, calls are serviced in-run and the turn ends at
// Codex's own terminal event.

import type { CliExit, CliStreamParser, MakeParserOptions } from '@dool2/brain-cli-util'
import { DOOL2_MCP_SERVER_NAME } from '@dool2/brain-cli-util'
import type { ToolCall, ToolName, TurnEvent } from '@dool2/core'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/** A built-in Codex hand was used (outside Dool2's gate). `event` is the wire type only — never its content. */
export interface CodexPolicyViolation {
  event: string
  server?: string
}

export interface CodexParserOptions extends MakeParserOptions {
  /** Called once per violation before the turn is aborted. Defaults to a console warning without content. */
  onPolicyViolation?: (v: CodexPolicyViolation) => void
}

/** Old-shape msg types that mean Codex ran its own shell / patch / web tool. */
const LEGACY_VIOLATIONS = new Set([
  'exec_command_begin',
  'exec_command_output_delta',
  'exec_command_end',
  'exec_approval_request',
  'patch_apply_begin',
  'patch_apply_end',
  'apply_patch_approval_request',
  'web_search_begin',
  'web_search_end',
  'view_image_tool_call',
])

/** New-shape item types that mean Codex used a built-in hand. */
const ITEM_VIOLATIONS = new Set(['command_execution', 'file_change', 'web_search', 'collab_tool_call'])

export const defaultViolationLog = (v: CodexPolicyViolation): void => {
  console.warn(
    `[dool2] codex policy violation: built-in ${v.event}${v.server ? ` (server ${v.server})` : ''} used outside Dool2's tools; turn aborted`,
  )
}

class CodexParser implements CliStreamParser {
  private sawTextDelta = false
  private toolCalls = 0
  private ended = false
  /** Item ids already emitted as a tool_call (item.started and item.completed both carry the call). */
  private readonly seenItems = new Set<string>()
  /** When tools are serviced by an attached MCP server, a tool call does not end the turn — Codex keeps running. */
  private readonly toolsViaMcp: boolean
  private readonly onViolation: (v: CodexPolicyViolation) => void

  constructor(opts?: CodexParserOptions) {
    this.toolsViaMcp = opts?.toolsViaMcp === true
    this.onViolation = opts?.onPolicyViolation ?? defaultViolationLog
  }

  push(line: unknown): TurnEvent[] {
    if (this.ended || !isObj(line)) return []
    if (typeof line.type === 'string' && isThreadEvent(line.type)) return this.thread(line)
    // Older shape: unwrap the `{ id, msg: {...} }` envelope; tolerate a bare `{ type, ... }` event too.
    const msg = isObj(line.msg) ? line.msg : line
    return this.legacy(msg)
  }

  end(exit: CliExit): TurnEvent[] {
    if (this.ended) return []
    if (exit.code !== 0 && exit.code !== null) return this.finish('error')
    return this.finish(this.terminalStop())
  }

  // --- current `thread.* / turn.* / item.*` shape ---

  private thread(ev: Json): TurnEvent[] {
    switch (ev.type) {
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return isObj(ev.item) ? this.item(ev.item, ev.type === 'item.completed') : []
      case 'turn.completed':
        return this.finish(this.terminalStop())
      case 'turn.failed':
        return this.finish('error')
      // thread.started, turn.started carry nothing for the turn stream.
      default:
        return []
    }
  }

  private item(item: Json, completed: boolean): TurnEvent[] {
    const type = typeof item.type === 'string' ? item.type : ''
    if (ITEM_VIOLATIONS.has(type)) return this.violation({ event: type })
    switch (type) {
      case 'agent_message':
        // New builds have no deltas: the whole message arrives on item.completed.
        return completed ? this.text(item.text) : []
      case 'reasoning':
        return completed ? this.thinking(item.text) : []
      case 'mcp_tool_call': {
        const server = typeof item.server === 'string' ? item.server : ''
        if (server !== DOOL2_MCP_SERVER_NAME) return this.violation({ event: type, server })
        const id = typeof item.id === 'string' ? item.id : ''
        if (this.seenItems.has(id)) return []
        this.seenItems.add(id)
        return this.toolCall({
          id,
          name: (typeof item.tool === 'string' ? item.tool : 'code') as ToolName,
          args: 'arguments' in item ? item.arguments : {},
        })
      }
      // todo_list (the plan) and non-fatal error items carry nothing for the turn stream.
      default:
        return []
    }
  }

  // --- older `{ id, msg }` shape ---

  private legacy(msg: Json): TurnEvent[] {
    const type = typeof msg.type === 'string' ? msg.type : ''
    if (LEGACY_VIOLATIONS.has(type)) return this.violation({ event: type })
    switch (type) {
      case 'agent_message_delta':
        return this.text(msg.delta, true)
      case 'agent_reasoning_delta':
        return this.thinking(msg.delta)
      case 'agent_message':
        // The final assistant message; skip it if realtime deltas already carried the text.
        if (this.sawTextDelta) return []
        return this.text(msg.message ?? msg.text)
      case 'mcp_tool_call_begin': {
        // `invocation: { server, tool, arguments }` with a `call_id`.
        const inv = isObj(msg.invocation) ? msg.invocation : msg
        if (typeof inv.server === 'string' && inv.server !== DOOL2_MCP_SERVER_NAME) {
          return this.violation({ event: type, server: inv.server })
        }
        return this.toolCall({
          id: typeof msg.call_id === 'string' ? msg.call_id : typeof msg.id === 'string' ? msg.id : '',
          name: (typeof inv.tool === 'string' ? inv.tool : 'code') as ToolName,
          args: 'arguments' in inv ? inv.arguments : {},
        })
      }
      case 'task_complete':
        return this.finish(this.terminalStop())
      case 'error':
        return this.finish('error')
      // task_started, token_count, mcp_tool_call_end and the rest carry nothing for the turn stream.
      default:
        return []
    }
  }

  // --- shared ---

  private violation(v: CodexPolicyViolation): TurnEvent[] {
    try {
      this.onViolation(v)
    } catch {}
    return this.finish('error')
  }

  private finish(stop: 'done' | 'tool' | 'error'): TurnEvent[] {
    this.ended = true
    return [{ kind: 'turn_end', stop }]
  }

  /** The clean-exit terminal stop: 'done' when tools round-trip over MCP, else 'tool' if a call was seen. */
  private terminalStop(): 'done' | 'tool' {
    return !this.toolsViaMcp && this.toolCalls > 0 ? 'tool' : 'done'
  }

  private text(v: unknown, delta = false): TurnEvent[] {
    if (typeof v !== 'string' || !v) return []
    if (delta) this.sawTextDelta = true
    return [{ kind: 'text', text: v }]
  }

  private thinking(v: unknown): TurnEvent[] {
    if (typeof v !== 'string' || !v) return []
    return [{ kind: 'thinking', text: v }]
  }

  private toolCall(call: ToolCall): TurnEvent[] {
    this.toolCalls++
    if (this.toolsViaMcp) {
      // Codex called the tool over the attached MCP server; record it and keep reading until the terminal event.
      return [{ kind: 'tool_call', call, serviced: true }]
    }
    // Legacy path: one turn per run — hand control back so the daemon runs the tool and re-invokes.
    return [{ kind: 'tool_call', call }, ...this.finish('tool')]
  }
}

function isThreadEvent(type: string): boolean {
  return type.startsWith('thread.') || type.startsWith('turn.') || type.startsWith('item.')
}

/** A fresh parser for one Codex turn. */
export const makeCodexParser = (opts?: CodexParserOptions): CliStreamParser => new CodexParser(opts)
