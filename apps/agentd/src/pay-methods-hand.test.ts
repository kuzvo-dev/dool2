import { makeFakeBridges } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { InMemoryVault, makeVaultBridge } from './vault.js'

describe('the vault hand lists payment methods by name (ADR 0083)', () => {
  it('main one first, never more than a card company and the last 4 digits', async () => {
    const vault = new InMemoryVault([])
    vault.setPayMethods([
      { id: 'a', kind: 'naverpay', addedAt: '2026-01-01T00:00:00Z' },
      {
        id: 'b',
        kind: 'card',
        issuer: '신한카드',
        last4: '1234',
        nickname: '생활비',
        addedAt: '2026-01-01T00:00:00Z',
      },
    ])
    const hand = makeVaultBridge(vault, { page: makeFakeBridges().page, level: () => 'ask' })
    expect(await hand.payMethods?.()).toEqual([
      { id: 'a', title: '네이버페이', detail: '', main: true },
      { id: 'b', title: '신한카드', detail: '생활비 · 끝 1234', main: false },
    ])
  })
})
