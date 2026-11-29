// Demo lines of "what Dool2 knows" for the smoke screenshot of the memory list (AGENTS.md §2). Made-up data on
// generic services, no real names. Korean lives in this `locales/` file (ADR 0029).

import type { MemoryEntry } from '@dool2/engine'
import type { Lang } from '@dool2/i18n'

const DAY = 86_400_000
const T = Date.parse('2026-11-28T09:00:00Z')

export function demoMemory(lang: Lang): MemoryEntry[] {
  const ko = lang === 'ko'
  const line = (e: Omit<MemoryEntry, 'createdAt' | 'updatedAt' | 'seenAt'> & { at: number }): MemoryEntry => {
    const { at, ...rest } = e
    return { ...rest, seenAt: at, createdAt: at, updatedAt: at }
  }
  return [
    line({
      id: 'd1',
      kind: 'done',
      what: ko ? '에어프라이어 주문' : 'Air fryer order',
      value: ko ? '89,000원 결제, 12월 2일 도착 예정' : 'Paid 89,000 KRW; arriving Dec 2',
      source: ko ? '쇼핑몰' : 'Shopping mall',
      nextCheckAt: T + 4 * DAY,
      watch: true,
      by: 'dool2',
      at: T,
    }),
    line({
      id: 'd2',
      kind: 'done',
      what: ko ? '제주 숙소 예약' : 'Jeju stay booking',
      value: ko ? '12월 20~22일, 무료 취소는 12월 17일까지' : 'Dec 20-22; free cancellation until Dec 17',
      source: ko ? '숙박 예약 사이트' : 'Stay booking site',
      nextCheckAt: T + 18 * DAY,
      watch: true,
      by: 'dool2',
      at: T - DAY,
    }),
    line({
      id: 'f1',
      kind: 'fact',
      what: ko ? '2025년 총급여' : '2025 total salary',
      value: ko ? '4,120만 원' : '41,200,000 KRW',
      source: ko ? '국세 포털' : 'Tax portal',
      asOf: T - 30 * DAY,
      by: 'dool2',
      at: T - 2 * DAY,
    }),
    line({
      id: 'p1',
      kind: 'pref',
      what: ko ? '비행기 좌석' : 'Flight seats',
      value: ko ? '창가 자리가 좋아요' : 'I like window seats',
      by: 'dool2',
      at: T - 5 * DAY,
    }),
  ]
}
