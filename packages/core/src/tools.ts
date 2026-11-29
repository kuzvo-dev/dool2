// The few tools the brain drives (v2: few tools, big hands). A code-execution tool does the broad work (page, vault,
// PC apps, files); the rest are the small deliberate ones. Each tool call passes through the autonomy gate before it
// runs. This file is the shared vocabulary between the core, the brains, and the daemon.

import type { ActionTier } from './autonomy.js'

/** The small, fixed tool set. New site abilities arrive as skills, not as new tools. */
export type ToolName = 'code' | 'ask' | 'approve' | 'task' | 'memory'

export interface ToolSpec {
  name: ToolName
  /** One line the brain sees: when to use it. */
  description: string
}

export interface ToolCall {
  id: string
  name: ToolName
  /** JSON arguments as the brain produced them. */
  args: unknown
}

export interface ToolResult {
  id: string
  /** Plain text or structured data the brain reads back. Secrets are never placed here. */
  content: string
  isError?: boolean
}

/**
 * Runs one tool call and returns its result. This is the single seam between a brain that calls tools and the daemon
 * that owns them: the daemon/engine builds a handler that runs `code` in the sandbox THROUGH the autonomy gate (and
 * services the small tools), and both the in-process turn loop and the MCP tool server (the subscription CLIs) call
 * exactly this. Secrets never cross it — a ToolResult carries only masked values, never a password/card/PIN.
 */
export type ToolHandler = (call: ToolCall) => Promise<ToolResult>

/**
 * What an acting call targets, as structured facts rather than the label string. The classifier resolves this against
 * the live page (the element behind a ref, the focused field's form) and the approval envelope fingerprints it, so a
 * signature binds to the target and not to "click e7".
 */
export type ActionTarget =
  | { kind: 'page-ref'; method: 'click' | 'type'; ref: string }
  | { kind: 'page-key'; key: string }
  | { kind: 'page-goto'; url: string }
  | {
      kind: 'page-fetch'
      /** Upper-case HTTP method. */
      method: string
      url: string
      /** The request body, kept host-side so the envelope can hash it. Never shown to the AI by the gate. */
      body?: string
    }
  | { kind: 'pc-node'; method: 'click' | 'type'; nodeId: string }
  | { kind: 'other'; bridge: string; method: string }

/** A single step the gate must weigh (produced while a `code` tool runs and wants to act on a page). */
export interface GatedAction {
  tier: ActionTier
  /** Human label for the approval card / log, e.g. the button text or "Send 50,000 won". */
  label: string
  amountKrw?: number
  merchantKnown?: boolean
  /** The structured target of the call, when the bridge knows it (page refs, keys, fetch requests, PC nodes). */
  target?: ActionTarget
}

/** A JSON Schema object for a tool's arguments. Kept loose: only plain object schemas are emitted. */
export interface ToolInputSchema {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
}

/**
 * The argument schema of each tool, matching exactly what the engine's handler reads off a call (`code.code`,
 * `ask.question`, `approve.label`, `task.title`, memory's free-form op). The single source for every brain that
 * declares tools to a model: the MCP server (subscription CLIs) and the API-key brain.
 */
export const TOOL_INPUT_SCHEMAS: Record<ToolName, ToolInputSchema> = {
  code: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description:
          'JavaScript/TypeScript to run in the sandbox. The page/vault/pc/fs hands are in scope; acting calls pass the autonomy gate.',
      },
    },
    required: ['code'],
    additionalProperties: false,
  },
  ask: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'The question to put to the user.' },
      reason: {
        type: 'string',
        enum: ['needs_person', 'approval', 'identity', 'captcha'],
        description:
          'Why only the person can answer: a choice or fact that is theirs alone, approval of money/contact/deletion, an identity check, or a CAPTCHA.',
      },
    },
    required: ['question'],
    additionalProperties: false,
  },
  approve: {
    type: 'object',
    properties: {
      label: { type: 'string', description: 'What the user is approving, e.g. "Send 50,000 won".' },
    },
    required: ['label'],
    additionalProperties: false,
  },
  task: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short title for the background task or subagent.' },
    },
    required: ['title'],
    additionalProperties: false,
  },
  memory: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'search or write.' },
      text: { type: 'string', description: 'The query to search, or the note to write.' },
    },
    additionalProperties: true,
  },
}

/** The argument schema for a tool; a permissive object for a name outside the fixed set. */
export function toolInputSchema(name: string): ToolInputSchema {
  return (
    (TOOL_INPUT_SCHEMAS as Record<string, ToolInputSchema>)[name] ?? {
      type: 'object',
      properties: {},
      additionalProperties: true,
    }
  )
}

export const TOOLS: ToolSpec[] = [
  {
    name: 'code',
    description:
      'Run code to read and act on the open page, the vault, PC apps, and files. The broad hand: prefer the data path (the site API with the user session) before clicking.',
  },
  {
    name: 'ask',
    description:
      'Ask the person a question: { question, reason }. For what only they can give — reason "needs_person" (a choice that is theirs, a fact no account, mail, memory or file holds), "approval" (money, contact, deletion), "identity" or "captcha". Look in memory, the vault, connected services and pages first.',
  },
  { name: 'approve', description: 'Request a phone signature for a pay/contact/delete action.' },
  { name: 'task', description: 'Start or hand off a background task, or spawn a subagent.' },
  { name: 'memory', description: 'Search or write the user memory.' },
]
