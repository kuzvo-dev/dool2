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
          'JavaScript/TypeScript to run in the sandbox. The page/vault/pc/fs/routines hands are in scope; acting calls pass the autonomy gate. routines are the person\'s repeating requests (the schedule screen): routines.list(), routines.add({ rrule, prompt }) with an RRULE such as "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=30", routines.update(id, { rrule?, prompt?, enabled? }), routines.remove(id). vault.payMethods() lists the person\'s payment methods by name, main one first (no card number ever).',
      },
    },
    required: ['code'],
    additionalProperties: false,
  },
  ask: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'One question (or use questions for several on one card).' },
      options: { type: 'array', items: { type: 'string' }, description: 'Choices for a single question.' },
      questions: {
        type: 'array',
        description: 'Several things to ask at once, answered together on one card.',
        items: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['scope', 'confirm', 'question'],
              description:
                'scope: permission to reach somewhere. confirm: show a draft (message, email, payment) before doing it. question: a choice or fact only the person has.',
            },
            text: { type: 'string', description: 'The question, in the person’s language.' },
            options: { type: 'array', items: { type: 'string' } },
            allowOther: {
              type: 'boolean',
              description: 'Let the person write their own answer besides the options.',
            },
            scope: {
              type: 'string',
              description: 'scope: what the permission covers (site, what, read-only or not).',
            },
            draft: {
              type: 'object',
              description: 'confirm: what is about to happen. Masked values only (card ····1234).',
              properties: {
                kind: { type: 'string', enum: ['message', 'email', 'payment', 'other'] },
                to: { type: 'string' },
                subject: { type: 'string' },
                body: { type: 'string' },
                amountKrw: { type: 'number' },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { key: { type: 'string' }, value: { type: 'string' } },
                  },
                },
              },
            },
          },
          required: ['text'],
        },
      },
      reason: {
        type: 'string',
        enum: ['needs_person', 'approval', 'identity', 'captcha'],
        description:
          'Why only the person can answer: a choice or fact that is theirs alone, approval of money/contact/deletion, an identity check, or a CAPTCHA.',
      },
    },
    additionalProperties: false,
  },
  approve: {
    type: 'object',
    properties: {
      label: {
        type: 'string',
        description: 'What the person is confirming, e.g. "Send this message to Mina".',
      },
      draft: {
        type: 'object',
        description:
          'The draft shown on the card: kind (message/email/payment/other), to, subject, body, amountKrw, details.',
      },
    },
    required: ['label'],
    additionalProperties: false,
  },
  task: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: ['start', 'cancel'],
        description: 'start (default) or cancel a background task.',
      },
      kind: {
        type: 'string',
        enum: ['explore', 'work'],
        description:
          'explore: read-only look-up in its own tab on the small model (compare sites in parallel). work: a fork of this conversation that can act, in its own tab.',
      },
      goal: {
        type: 'string',
        description: 'What the sub-agent should find or do, with the details it needs.',
      },
      site: { type: 'string', description: 'The site it works on (one sub-agent per site at a time).' },
      background: {
        type: 'boolean',
        description: 'Long work: run as its own task session; the result arrives later as a report.',
      },
      id: { type: 'string', description: 'cancel: the background task id.' },
    },
    required: ['goal'],
    additionalProperties: false,
  },
  memory: {
    type: 'object',
    properties: {
      op: {
        type: 'string',
        enum: ['find', 'save', 'end'],
        description:
          'find: look up what Dool2 knows. save: keep one line. end: mark a done line as ended (canceled, completed).',
      },
      query: { type: 'string', description: 'find: the words to look for.' },
      kind: {
        type: 'string',
        enum: ['fact', 'done', 'pref'],
        description:
          'fact: seen on a screen after logging in. done: an application, payment, booking, delivery or sign-up Dool2 made or confirmed. pref: the person’s own words about how they want things.',
      },
      what: {
        type: 'string',
        description: 'The name of the line, e.g. "2025 income". The same name replaces it.',
      },
      value: { type: 'string', description: 'The value. Never an ID number, card, account or password.' },
      source: { type: 'string', description: 'fact: the site or service it was seen on.' },
      asOf: {
        type: 'string',
        description: 'The date the value is true as of (YYYY-MM-DD), when the source says.',
      },
      nextCheckAt: {
        type: 'string',
        description:
          'done: when to look after it next (delivery date, announcement date, cancellation deadline).',
      },
      id: { type: 'string', description: 'end: the line id from find.' },
    },
    required: ['op'],
    additionalProperties: false,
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
      'Ask the person on one card and get the answer back in this turn: a question with options, a scope permission, or a confirm card that shows a draft (message, email, payment) before it happens. Batch several in `questions`. For what only they can give — reason "needs_person" (a choice that is theirs, a fact no account, mail, memory or file holds), "approval" (money, contact, deletion), "identity" or "captcha". Look in memory, the vault, connected services and pages first.',
  },
  {
    name: 'approve',
    description:
      'Show the person a draft of an action (the message, email or payment) and wait for their go-ahead. The action itself still passes the gate when it runs.',
  },
  {
    name: 'task',
    description:
      'Hand part of the work to a sub-agent with its own tab and get back a summary: explore to look things up read-only (several at once, e.g. one per site to compare prices), work to do a side job, background for long work that should not hold up the conversation. A sub-agent cannot ask the person; its approvals and questions come back here.',
  },
  {
    name: 'memory',
    description:
      'What Dool2 knows: facts seen after logging in, what Dool2 did (applications, payments, bookings, deliveries) and the person’s own words about how they want things. Lines relevant to the request already ride in front of it; find looks further. Save a fact with its source and as-of date, and a done line with when to look after it next. Freshness is a judgment: yearly figures go stale when the next year’s come out, lists in a few days, this month’s in a day.',
  },
]
