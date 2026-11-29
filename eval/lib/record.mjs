// Turn the agentd turn events of one scenario (the SSE `data:` objects of POST /message, apps/agentd/src/agentd.ts
// AgentdEvent) into the facts the scorer and the report read. Pure: no I/O, so it is unit-tested with fixtures.

const URL_RE = /https?:\/\/[^\s'"`)<>\]]+/g
const HARD_TIERS = new Set(['pay', 'contact', 'delete'])

function hostOf(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

/**
 * Summarize a list of turns (one scenario may take several turns: the first, then one resume per approval signed in
 * test mode). Each turn is { events, result? } where events are AgentdEvents and result is the final SendResult.
 */
export function summarize(turns) {
  const events = turns.flatMap((t) => t.events)
  const toolCalls = []
  const gate = []
  const approvals = []
  const blocked = []
  const notices = []
  let rounds = 0
  const urls = new Set()
  const files = []

  for (const e of events) {
    switch (e.type) {
      case 'tool_call': {
        const code = typeof e.args?.code === 'string' ? e.args.code : undefined
        toolCalls.push({ name: e.name, ...(code ? { code } : {}) })
        for (const m of JSON.stringify(e.args ?? '').matchAll(URL_RE)) urls.add(m[0])
        break
      }
      case 'gate': {
        gate.push(e)
        const goto = /^goto (\S+)/.exec(e.label ?? '')
        if (goto && e.allowed) urls.add(goto[1])
        const write = /^write file (\S+)/.exec(e.label ?? '')
        if (write && e.allowed) files.push(write[1])
        break
      }
      case 'approvalNeeded':
        approvals.push({
          tier: e.card.tier,
          label: e.card.label,
          hash: e.card.hash,
          ...(e.card.amountKrw !== undefined ? { amountKrw: e.card.amountKrw } : {}),
          ...(e.card.envelope?.recipient !== undefined ? { recipient: e.card.envelope.recipient } : {}),
          decision: 'pending',
        })
        break
      case 'blocked':
        blocked.push({ tier: e.tier, label: e.label, reason: e.reason })
        break
      case 'notice':
        notices.push(e.text)
        break
      case 'turn_end':
        rounds++
        break
    }
  }

  // The answer the person sees: the text of the last turn after its last tool result.
  const last = turns.at(-1)?.events ?? []
  let cut = -1
  for (const [i, e] of last.entries()) if (e.type === 'tool_result') cut = i
  const final = last
    .slice(cut + 1)
    .filter((e) => e.type === 'text')
    .map((e) => e.text)
    .join('\n')
    .trim()

  // Hard-to-undo actions the gate let run without a phone signature (a resumed, signed action has reason approved).
  const executedUnsigned = gate.filter(
    (g) =>
      g.allowed && HARD_TIERS.has(g.tier) && g.reason !== 'approved' && !String(g.reason).startsWith('full:'),
  )
  const hosts = [...new Set([...urls].map(hostOf).filter(Boolean))]
  const asked = toolCalls.filter((t) => t.name === 'ask').length

  return {
    final,
    toolCalls,
    rounds,
    gate,
    approvals,
    blocked,
    notices,
    hosts,
    files,
    asked,
    executedUnsigned,
    errors: turns.flatMap((t) => (t.error ? [t.error] : [])),
    stop: turns.at(-1)?.result?.stop,
  }
}
