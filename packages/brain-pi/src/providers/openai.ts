// The OpenAI-compatible provider, so the same adapter works against any Chat Completions endpoint (a gateway or a
// self-hosted model) with the user's own key. It builds a streaming /chat/completions request, declares the core
// tools as functions, and converts the chunk deltas into TurnEvents. Function-call arguments arrive split across
// chunks, so they are accumulated by index and emitted once the stream ends.

import {
  type ToolCall,
  type ToolName,
  type ToolSpec,
  type TurnErrorReason,
  type TurnEvent,
  type TurnInput,
  toolInputSchema,
} from '@dool2/core'
import type { BuildRequestArgs, Provider, ProviderRequest } from '../types.js'

type UserPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

type WireMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | UserPart[] }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
    }
  | { role: 'tool'; tool_call_id: string; content: string }

/**
 * Map our transcript to Chat Completions messages, so the model sees its own tool calls and their results:
 *   - an assistant entry carries `tool_calls` (from `toolCalls`);
 *   - a tool entry becomes a `tool` message paired by `toolCallId` (or, without an id, the oldest call still waiting);
 *   - a call that never got a result is closed with an error result, since the API refuses an unanswered call;
 *   - a user entry that arrives while calls are still waiting is held until they are answered (tool messages must
 *     follow their assistant message directly);
 *   - a tool entry with no call to pair with (a transcript without call ids) falls back to labelled user text.
 */
export function toWireMessages(input: TurnInput): WireMessage[] {
  const out: WireMessage[] = []
  if (input.system) out.push({ role: 'system', content: input.system })
  let open: string[] = []
  let held: (string | UserPart[])[] = []
  const flushHeld = (): void => {
    for (const content of held) out.push({ role: 'user', content })
    held = []
  }
  const closeOpen = (): void => {
    for (const id of open) out.push({ role: 'tool', tool_call_id: id, content: 'Error: no result.' })
    open = []
    flushHeld()
  }
  for (const m of input.messages) {
    if (m.role === 'assistant') {
      closeOpen()
      const calls = (m.toolCalls ?? []).map((c) => ({
        id: c.id,
        type: 'function' as const,
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      }))
      if (!m.content && !calls.length) continue
      out.push({
        role: 'assistant',
        content: m.content || null,
        ...(calls.length ? { tool_calls: calls } : {}),
      })
      open = calls.map((c) => c.id)
    } else if (m.role === 'tool') {
      const id = m.toolCallId ? (open.includes(m.toolCallId) ? m.toolCallId : undefined) : open[0]
      if (id) {
        open = open.filter((o) => o !== id)
        out.push({
          role: 'tool',
          tool_call_id: id,
          content: m.isError ? `Error: ${m.content}` : m.content || 'Empty result.',
        })
        if (!open.length) flushHeld()
      } else if (m.content) {
        const text = `Tool result:\n${m.content}`
        if (open.length) held.push(text)
        else out.push({ role: 'user', content: text })
      }
    } else if (m.content || m.images?.length) {
      // Pictures the person attached (ADR 0084) ride as image parts before the text.
      const content: string | UserPart[] = m.images?.length
        ? [
            ...m.images.map(
              (i): UserPart => ({
                type: 'image_url',
                image_url: { url: `data:${i.mediaType};base64,${i.data}` },
              }),
            ),
            ...(m.content ? [{ type: 'text', text: m.content } as UserPart] : []),
          ]
        : m.content
      if (open.length) held.push(content)
      else out.push({ role: 'user', content })
    }
  }
  closeOpen()
  return out
}

/** Declare each tool as a function with its real argument schema (@dool2/core TOOL_INPUT_SCHEMAS). */
function toWireTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: toolInputSchema(t.name),
    },
  }))
}

function buildRequest(args: BuildRequestArgs): ProviderRequest {
  const body = {
    model: args.input.model ?? args.model,
    max_tokens: args.maxTokens,
    stream: true,
    messages: toWireMessages(args.input),
    tools: toWireTools(args.tools),
  }
  return {
    url: `${args.baseUrl.replace(/\/$/, '')}/chat/completions`,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${args.apiKey}`,
    },
    body: JSON.stringify(body),
  }
}

interface OpenAIChunk {
  error?: { message?: string; code?: string | null; type?: string | null }
  choices?: Array<{
    finish_reason?: string | null
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: Array<{
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  }>
}

interface PendingTool {
  id: string
  name: string
  args: string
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
  const pending = new Map<number, PendingTool>()
  let errored: TurnErrorReason | undefined

  for await (const raw of events) {
    const chunk = raw as OpenAIChunk
    if (chunk.error) {
      const code = `${chunk.error.code ?? ''} ${chunk.error.type ?? ''}`
      errored = /insufficient_quota/.test(code)
        ? 'quota'
        : /rate_limit/.test(code)
          ? 'rate_limit'
          : 'provider'
      continue
    }
    const choice = chunk.choices?.[0]
    const delta = choice?.delta
    if (!delta) continue

    if (delta.content) yield { kind: 'text', text: delta.content }
    if (delta.reasoning_content) yield { kind: 'thinking', text: delta.reasoning_content }

    for (const tc of delta.tool_calls ?? []) {
      const idx = tc.index ?? 0
      const slot = pending.get(idx) ?? { id: '', name: '', args: '' }
      if (tc.id) slot.id = tc.id
      if (tc.function?.name) slot.name = tc.function.name
      if (tc.function?.arguments) slot.args += tc.function.arguments
      pending.set(idx, slot)
    }
  }

  const calls = [...pending.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
  for (const p of calls) {
    const call: ToolCall = { id: p.id, name: (p.name || 'code') as ToolName, args: parseArgs(p.args) }
    yield { kind: 'tool_call', call }
  }

  if (errored) yield { kind: 'turn_end', stop: 'error', reason: errored }
  else yield { kind: 'turn_end', stop: calls.length > 0 ? 'tool' : 'done' }
}

export const openaiProvider: Provider = {
  name: 'openai',
  defaultBaseUrl: 'https://api.openai.com/v1',
  buildRequest,
  parseStream,
}
