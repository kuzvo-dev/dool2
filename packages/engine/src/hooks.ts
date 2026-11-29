// The hooks of the turn loop (ADR 0049). The loop itself only runs brain rounds and tool calls; everything that
// shapes a turn — compaction, per-round model choice, the finish check, steering — plugs in here, so each concern is
// one small module with its own tests instead of a branch inside the loop.

import type { ToolCall, ToolResult, TurnInput } from '@dool2/core'

export type Message = TurnInput['messages'][number]

/** What every hook can read about the turn so far. */
export interface LoopContext {
  /** The brain round about to run (or that just ran), starting at 0. */
  round: number
  /** The working messages the next brain round will see (after any transformContext). */
  messages: readonly Message[]
  /** The user's request for this turn (the message that started it). */
  request: string
  /** Aborted when the caller stopped the turn. */
  signal: AbortSignal
}

/** beforeToolCall can rewrite the call, or answer it without running it (the result goes back to the brain). */
export interface BeforeToolCallResult {
  call?: ToolCall
  result?: ToolResult
}

/** The context finishTurn reads when the brain says it is done. */
export interface FinishContext extends LoopContext {
  /** The brain's final answer text for this round (all text of the round, joined). */
  answer: string
  /** Every tool call and its result in this turn so far, in order — the evidence a judge reads. */
  evidence: { call: ToolCall; result: ToolResult }[]
  /** How many times finishTurn already sent the turn back to work. */
  continues: number
}

/** finishTurn returns `continueWith` to send the turn back to work with that note as the next user message. */
export interface FinishDecision {
  continueWith?: string
}

/** The model/effort a round runs on. Omitted fields keep the brain's own default. */
export interface RoundSettings {
  model?: string
  effort?: TurnInput['effort']
}

export interface LoopHooks {
  /** Runs before every tool call, including calls a CLI brain services through handle.tools. */
  beforeToolCall?(
    call: ToolCall,
    ctx: LoopContext,
  ): Promise<BeforeToolCallResult | undefined> | BeforeToolCallResult | undefined
  /** Runs after every tool call; may replace the result the brain reads. */
  afterToolCall?(
    call: ToolCall,
    result: ToolResult,
    ctx: LoopContext,
  ): Promise<ToolResult | undefined> | ToolResult | undefined
  /** Runs when the brain ends a round without asking for tools: return `continueWith` to keep working. */
  finishTurn?(ctx: FinishContext): Promise<FinishDecision | undefined> | FinishDecision | undefined
  /** Picks the model/effort for the next round. */
  prepareNextTurn?(ctx: LoopContext): Promise<RoundSettings | undefined> | RoundSettings | undefined
  /** Reshapes the working messages before a round (compaction). The returned list replaces the working list. */
  transformContext?(messages: Message[], ctx: LoopContext): Promise<Message[]> | Message[]
  /** Messages the person sent while the turn runs, to inject at the next safe point. */
  getSteeringMessages?(): string[]
  /** Messages to run after the current work would finish, inside the same turn. */
  getFollowUpMessages?(): string[]
  /** Last look at the exact request before it goes to the brain (cache markers, request shaping). */
  prepareRequest?(input: TurnInput, ctx: LoopContext): Promise<TurnInput> | TurnInput
}

/**
 * Compose several hook sets into one, in order. Tool and request hooks chain (each sees the previous output);
 * finishTurn takes the first set that asks to continue; message sources concatenate; round settings merge with later
 * sets overriding earlier fields.
 */
export function composeHooks(...sets: (LoopHooks | undefined)[]): LoopHooks {
  const hs = sets.filter((h): h is LoopHooks => h !== undefined)
  return {
    async beforeToolCall(call, ctx) {
      let current = call
      for (const h of hs) {
        const r = await h.beforeToolCall?.(current, ctx)
        if (r?.result) return { call: current, result: r.result }
        if (r?.call) current = r.call
      }
      return current === call ? undefined : { call: current }
    },
    async afterToolCall(call, result, ctx) {
      let current = result
      for (const h of hs) current = (await h.afterToolCall?.(call, current, ctx)) ?? current
      return current
    },
    async finishTurn(ctx) {
      for (const h of hs) {
        const d = await h.finishTurn?.(ctx)
        if (d?.continueWith) return d
      }
      return undefined
    },
    async prepareNextTurn(ctx) {
      let out: RoundSettings | undefined
      for (const h of hs) {
        const s = await h.prepareNextTurn?.(ctx)
        if (s) out = { ...out, ...s }
      }
      return out
    },
    async transformContext(messages, ctx) {
      let current = messages
      for (const h of hs) if (h.transformContext) current = await h.transformContext(current, ctx)
      return current
    },
    getSteeringMessages() {
      return hs.flatMap((h) => h.getSteeringMessages?.() ?? [])
    },
    getFollowUpMessages() {
      return hs.flatMap((h) => h.getFollowUpMessages?.() ?? [])
    },
    async prepareRequest(input, ctx) {
      let current = input
      for (const h of hs) if (h.prepareRequest) current = await h.prepareRequest(current, ctx)
      return current
    },
  }
}
