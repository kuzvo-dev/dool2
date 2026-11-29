import { type AskCard, AskPicks } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { askItemView } from './ask.js'
import { appText } from './locales/app.js'

const card: AskCard = {
  id: 'c1',
  createdAt: 0,
  items: [
    { id: 'q1', kind: 'question', text: 'Which train?', options: ['08:00', '10:30'], allowOther: false },
    { id: 'q2', kind: 'scope', text: 'Read statements?', scope: 'card.example.com' },
    {
      id: 'q3',
      kind: 'confirm',
      text: 'Pay?',
      draft: { kind: 'payment', to: 'Rail', amountKrw: 59800, details: [{ key: 'Seat', value: '7-12A' }] },
    },
  ],
}

describe('ask card on the desktop', () => {
  it('shows each kind with its heading and a draft as rows', () => {
    const t = appText('en')
    const views = card.items.map((i) => askItemView(i, t))
    expect(views.map((v) => v.heading)).toEqual(['Please choose', 'Permission needed', 'Go ahead like this?'])
    expect(views[0]?.free).toBe(false)
    expect(views[2]?.draftTitle).toBe('Payment')
    expect(views[2]?.draftRows).toEqual([
      { key: 'To', value: 'Rail' },
      { key: 'Amount', value: '₩59,800' },
      { key: 'Seat', value: '7-12A' },
    ])
    expect(askItemView(card.items[1] as AskCard['items'][number], appText('ko')).heading).toBe(
      '허락이 필요해요',
    )
  })

  it('collects every answer before sending', () => {
    const picks = new AskPicks(card)
    picks.choose('q1', '10:30')
    picks.setYes('q2', true)
    expect(picks.complete).toBe(false)
    picks.setYes('q3', true)
    picks.write('q3', 'window seat please')
    expect(picks.complete).toBe(true)
    expect(picks.answers()).toEqual([
      { itemId: 'q1', choice: '10:30' },
      { itemId: 'q2', yes: true },
      { itemId: 'q3', yes: true, text: 'window seat please' },
    ])
    picks.write('q3', '')
    expect(picks.get('q3')).toEqual({ itemId: 'q3', yes: true })
  })
})
