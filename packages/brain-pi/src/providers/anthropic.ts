// The Anthropic Messages API provider (the maintainer's default). It builds a streaming /v1/messages request,
// declares the core tools as Anthropic tools, and converts the SSE deltas into TurnEvents. This is the plain
// API-key path: it sends only `x-api-key` and the public `anthropic-version`, never a Claude Code client id or a
// claude-cli user agent — it does not impersonate the official CLI.

import {
  type TokenUsage,
  type ToolCall,
  type ToolName,
  type ToolSpec,
  type TurnErrorReason,
  type TurnEvent,
  type TurnInput,
  toolInputSchema,
} from '@dool2/core'
import type { BuildRequestArgs, Provider, ProviderRequest } from '../types.js'

const ANTHROPIC_VERSION = '2023-06-01'

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

interface WireMessage {
  role: 'user' | 'assistant'
  content: Block[]
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Map our transcript to Anthropic's content blocks, so the model sees its own tool calls and their results:
 *   - an assistant entry becomes text + `tool_use` blocks (from `toolCalls`);
 *   - a tool entry becomes a `tool_result` block in the next user turn, paired by `toolCallId` (or, without an id, the
 *     oldest call still waiting for a result);
 *   - a call that never got a result is closed with an error result, since the API refuses an unanswered `tool_use`;
 *   - a tool entry with no call to pair with (a transcript without call ids) falls back to labelled plain text.
 * Consecutive same-role turns merge, and inside a user turn the `tool_result` blocks come first, as the API requires.
 */
export function toWireMessages(input: TurnInput): WireMessage[] {
  const out: WireMessage[] = []
  let open: string[] = []
  const push = (role: WireMessage['role'], blocks: Block[]): void => {
    if (!blocks.length) return
    const last = out.at(-1)
    if (last && last.role === role) last.content.push(...blocks)
    else out.push({ role, content: blocks })
    if (role === 'user') {
      const msg = out.at(-1) as WireMessage
      msg.content = [
        ...msg.content.filter((b) => b.type === 'tool_result'),
        ...msg.content.filter((b) => b.type !== 'tool_result'),
      ]
    }
  }
  const closeOpen = (): void => {
    push(
      'user',
      open.map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'No result.', is_error: true })),
    )
    open = []
  }
  for (const m of input.messages) {
    if (m.role === 'assistant') {
      closeOpen()
      const blocks: Block[] = m.content ? [{ type: 'text', text: m.content }] : []
      for (const c of m.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: isObj(c.args) ? c.args : {} })
        open.push(c.id)
      }
      push('assistant', blocks)
    } else if (m.role === 'tool') {
      const id = m.toolCallId ? (open.includes(m.toolCallId) ? m.toolCallId : undefined) : open[0]
      if (id) {
        open = open.filter((o) => o !== id)
        push('user', [
          {
            type: 'tool_result',
            tool_use_id: id,
            content: m.content || 'Empty result.',
            ...(m.isError ? { is_error: true } : {}),
          },
        ])
      } else if (m.content) {
        push('user', [{ type: 'text', text: `Tool result:\n${m.content}` }])
      }
    } else if (m.content || m.images?.length) {
      // Pictures the person attached (ADR 0084) go before the text, as the API recommends.
      push('user', [
        ...(m.images ?? []).map(
          (i): Block => ({
            type: 'image',
            source: { type: 'base64', media_type: i.mediaType, data: i.data },
          }),
        ),
        ...(m.content ? [{ type: 'text', text: m.content } as Block] : []),
      ])
    }
  }
  closeOpen()
  return out
}

/** Anthropic's prompt-cache marker (ADR 0050). The default life is 5 minutes, renewed on every hit. */
const EPHEMERAL = { type: 'ephemeral' } as const

/**
 * The system prompt as blocks, with a cache breakpoint at the end of the stable prefix (the last cacheable part), so
 * tools + persona + rules + pinned instructions are read from the cache on every request of a turn and across turns.
 * Without parts it stays one string, as before.
 */
function toWireSystem(input: TurnInput): string | unknown[] {
  const parts = input.systemParts
  if (!parts?.length || !parts.some((p) => p.cacheable)) return input.system
  const last = parts.map((p) => p.cacheable === true).lastIndexOf(true)
  return parts.map((p, i) => ({
    type: 'text',
    text: p.text,
    ...(i === last ? { cache_control: EPHEMERAL } : {}),
  }))
}

/**
 * A second breakpoint on the last message, so the next request of the same turn (after a tool round) reads the whole
 * conversation so far from the cache and pays full price only for what was added.
 */
function withMessageBreakpoint(messages: WireMessage[]): unknown[] {
  return messages.map((m, i) =>
    i === messages.length - 1
      ? {
          role: m.role,
          content: m.content.map((block, j) =>
            j === m.content.length - 1 ? { ...block, cache_control: EPHEMERAL } : block,
          ),
        }
      : m,
  )
}

/** Declare each tool with its real argument schema (@dool2/core TOOL_INPUT_SCHEMAS). */
function toWireTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: toolInputSchema(t.name),
  }))
}

function buildRequest(args: BuildRequestArgs): ProviderRequest {
  const body = {
    model: args.input.model ?? args.model,
    max_tokens: args.maxTokens,
    stream: true,
    system: toWireSystem(args.input),
    messages: args.input.systemParts?.some((p) => p.cacheable)
      ? withMessageBreakpoint(toWireMessages(args.input))
      : toWireMessages(args.input),
    tools: toWireTools(args.tools),
  }
  return {
    url: `${args.baseUrl.replace(/\/$/, '')}/v1/messages`,
    headers: {
      'content-type': 'application/json',
      'x-api-key': args.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify(body),
  }
}

interface AnthropicUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

interface AnthropicEvent {
  type?: string
  message?: { usage?: AnthropicUsage }
  usage?: AnthropicUsage
  content_block?: { type?: string; id?: string; name?: string }
  delta?: {
    type?: string
    text?: string
    thinking?: string
    partial_json?: string
    stop_reason?: string
  }
  error?: { type?: string; message?: string }
}

/** An in-stream error event's cause. */
function streamErrorReason(type: string | undefined): TurnErrorReason {
  return type === 'rate_limit_error' ? 'rate_limit' : type === 'authentication_error' ? 'auth' : 'provider'
}

interface PendingTool {
  id: string
  name: string
  json: string
}

function parseArgs(json: string): unknown {
  const text = json.trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

async function* parseStream(events: AsyncIterable<unknown>): AsyncGenerator<TurnEvent> {
  let pending: PendingTool | undefined
  let toolCalls = 0
  let errored: TurnErrorReason | undefined
  const usage: TokenUsage = { input: 0, output: 0 }
  let sawUsage = false
  const addUsage = (u: AnthropicUsage | undefined): void => {
    if (!u) return
    sawUsage = true
    usage.input += u.input_tokens ?? 0
    usage.output += u.output_tokens ?? 0
    if (u.cache_read_input_tokens) usage.cacheRead = (usage.cacheRead ?? 0) + u.cache_read_input_tokens
    if (u.cache_creation_input_tokens)
      usage.cacheWrite = (usage.cacheWrite ?? 0) + u.cache_creation_input_tokens
  }

  for await (const raw of events) {
    const e = raw as AnthropicEvent
    switch (e.type) {
      case 'message_start':
        addUsage(e.message?.usage)
        break
      case 'message_delta':
        // The final output count; the prompt counts already came with message_start.
        if (e.usage?.output_tokens !== undefined) {
          sawUsage = true
          usage.output = e.usage.output_tokens
        }
        break
      case 'content_block_start': {
        const block = e.content_block
        if (block?.type === 'tool_use') {
          pending = { id: block.id ?? '', name: block.name ?? 'code', json: '' }
        }
        break
      }
      case 'content_block_delta': {
        const d = e.delta
        if (d?.type === 'text_delta' && d.text) yield { kind: 'text', text: d.text }
        else if (d?.type === 'thinking_delta' && d.thinking) yield { kind: 'thinking', text: d.thinking }
        else if (d?.type === 'input_json_delta' && pending) pending.json += d.partial_json ?? ''
        break
      }
      case 'content_block_stop': {
        if (pending) {
          const call: ToolCall = {
            id: pending.id,
            name: pending.name as ToolName,
            args: parseArgs(pending.json),
          }
          toolCalls++
          yield { kind: 'tool_call', call }
          pending = undefined
        }
        break
      }
      case 'error': {
        errored = streamErrorReason(e.error?.type)
        break
      }
      default:
        break
    }
  }

  if (sawUsage) yield { kind: 'usage', usage }
  if (errored) yield { kind: 'turn_end', stop: 'error', reason: errored }
  else yield { kind: 'turn_end', stop: toolCalls > 0 ? 'tool' : 'done' }
}

export const anthropicProvider: Provider = {
  name: 'anthropic',
  defaultBaseUrl: 'https://api.anthropic.com',
  buildRequest,
  parseStream,
}
