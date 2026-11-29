// "What Dool2 knows" (ADR 0061): the memory list under My Dool2. The daemon keeps the ledger (SQLite); in the desktop
// the lines come through the preload bridge from the in-process agentd.memory(), and a delete calls agentd.forget()
// (the same API as the HTTP daemon's GET /memory and DELETE /memory/<id>). Pure and framework-free so it unit-tests in
// node: it maps a line to the strings a row shows and groups the lines by kind. renderer.ts paints the rows.

import type { MemoryEntry } from '@dool2/engine'
import type { AppText } from './locales/app.js'

/** One line as a row: what, the value, a meta line (where from, as-of, when seen, next look) and an optional badge. */
export interface MemoryRow {
  id: string
  what: string
  value: string
  meta: string
  badge?: string
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function memoryRow(e: MemoryEntry, t: AppText): MemoryRow {
  const m = t.memory
  const meta: string[] = []
  if (e.source && e.kind !== 'pref') meta.push(m.from(e.source))
  if (e.asOf !== undefined) meta.push(m.asOf(day(e.asOf)))
  meta.push(e.kind === 'pref' ? m.said(day(e.seenAt)) : m.seen(day(e.seenAt)))
  let badge: string | undefined
  if (e.kind === 'done') {
    if (e.ended) badge = m.ended
    else {
      if (e.nextCheckAt !== undefined) meta.push(m.nextCheck(day(e.nextCheckAt)))
      badge = e.watch ? m.watching : m.notWatching
    }
  }
  return { id: e.id, what: e.what, value: e.value, meta: meta.join(' · '), ...(badge ? { badge } : {}) }
}

/** The lines grouped by kind in screen order (done first: it is what Dool2 looks after), empty groups dropped. */
export function memoryGroups(
  entries: readonly MemoryEntry[],
  t: AppText,
): { kind: MemoryEntry['kind']; title: string; rows: MemoryRow[] }[] {
  const order: MemoryEntry['kind'][] = ['done', 'fact', 'pref']
  return order
    .map((kind) => ({
      kind,
      title: t.memory.kinds[kind],
      rows: entries
        .filter((e) => e.kind === kind)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((e) => memoryRow(e, t)),
    }))
    .filter((g) => g.rows.length > 0)
}
