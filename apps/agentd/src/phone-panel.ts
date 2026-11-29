// The Dool2 panel on the store app (ADR 0082): what is coming up (the routines), what Dool2 noted (the memory ledger,
// ADR 0061) and what it did lately (background task sessions, ADR 0062, and side-chat turns). Read-only facts, no
// secret: the ledger never holds one (the vault does), and routines and tasks carry only the person's own words.
import type { PanelActivity, PanelView } from '@dool2/protocol'
import { previewText } from '@dool2/protocol'
import type { Agentd } from './agentd.js'
import type { SideTurnRecord } from './side-threads.js'

/** Lines per list, newest first. */
const MEMORY_MAX = 60
const ACTIVITY_MAX = 30

const iso = (ms: number | undefined): string | undefined =>
  ms === undefined ? undefined : new Date(ms).toISOString()

/** Build the panel from the daemon's own state. `sideTurns` adds the side chats' turns to the activity list. */
export function panelView(agentd: Agentd, sideTurns: readonly SideTurnRecord[] = []): PanelView {
  const runner = agentd.routineRunner()
  const upcoming = (runner?.routines() ?? [])
    .map((r) => ({
      id: r.id,
      prompt: r.prompt,
      rrule: r.rrule,
      enabled: r.enabled,
      ...(r.nextRunAt !== undefined ? { nextRunAt: iso(r.nextRunAt) as string } : {}),
    }))
    .sort((a, b) => (a.nextRunAt ?? '~').localeCompare(b.nextRunAt ?? '~'))
  const memory = agentd
    .memory()
    .slice(0, MEMORY_MAX)
    .map((m) => ({
      id: m.id,
      kind: m.kind,
      what: m.what,
      value: m.value,
      ...(m.source ? { source: m.source } : {}),
      at: iso(m.updatedAt ?? m.seenAt) as string,
      ...(m.ended ? { ended: true } : {}),
    }))
  const tasks: (PanelActivity & { sort: number })[] = agentd.tasks().map((t) => ({
    id: t.id,
    title: previewText(t.goal, 80),
    status: t.status,
    startedAt: iso(t.startedAt) as string,
    ...(t.endedAt !== undefined ? { endedAt: iso(t.endedAt) as string } : {}),
    ...(t.summary ? { summary: previewText(t.summary, 140) } : {}),
    sort: t.startedAt,
  }))
  const side = sideTurns.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    startedAt: iso(t.startedAt) as string,
    ...(t.endedAt !== undefined ? { endedAt: iso(t.endedAt) as string } : {}),
    ...(t.summary ? { summary: t.summary } : {}),
    sort: t.startedAt,
  }))
  const activity = [...tasks, ...side]
    .sort((a, b) => b.sort - a.sort)
    .slice(0, ACTIVITY_MAX)
    .map(({ sort: _s, ...a }) => a)
  return { upcoming, memory, activity }
}
