import type { MemoryEntry } from '@dool2/engine'
import { describe, expect, it } from 'vitest'
import { appText } from './locales/app.js'
import { memoryGroups, memoryRow } from './memory.js'

const T0 = Date.parse('2026-11-20T00:00:00Z')
const base = { seenAt: T0, createdAt: T0, updatedAt: T0, by: 'dool2' as const }
const lines: MemoryEntry[] = [
  {
    ...base,
    id: 'f',
    kind: 'fact',
    what: '2025 income',
    value: '41,200,000 KRW',
    source: 'Tax portal',
    asOf: T0,
  },
  {
    ...base,
    id: 'd',
    kind: 'done',
    what: 'Air fryer order',
    value: 'Paid',
    nextCheckAt: T0 + 86_400_000,
    watch: true,
  },
  { ...base, id: 'p', kind: 'pref', what: 'Seats', value: 'Window seats', by: 'person' },
]

describe('memory list', () => {
  it('shows where a fact came from and when', () => {
    expect(memoryRow(lines[0] as MemoryEntry, appText('en')).meta).toBe(
      'from Tax portal · as of 2026-11-20 · seen 2026-11-20',
    )
  })

  it('shows the next look and whether Dool2 looks after a done line', () => {
    const row = memoryRow(lines[1] as MemoryEntry, appText('en'))
    expect(row.meta).toContain('next look 2026-11-21')
    expect(row.badge).toBe('Looking after it')
    expect(memoryRow({ ...(lines[1] as MemoryEntry), ended: true }, appText('en')).badge).toBe('ended')
  })

  it('groups done, then facts, then the person’s words, in both languages', () => {
    expect(memoryGroups(lines, appText('en')).map((g) => g.kind)).toEqual(['done', 'fact', 'pref'])
    expect(memoryGroups(lines, appText('ko'))[0]?.title).toBe('해 둔 일')
    expect(memoryGroups([], appText('en'))).toEqual([])
  })
})
