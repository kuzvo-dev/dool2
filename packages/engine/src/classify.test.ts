import type { GatedAction } from '@dool2/core'
import { describe, expect, it } from 'vitest'
import { defaultClassify } from './classify.js'
import { effectOf, parseAmountKrw } from './effects.js'

const click = (ref: string): GatedAction => ({
  tier: 'act',
  label: `click ${ref}`,
  target: { kind: 'page-ref', method: 'click', ref },
})
const enter: GatedAction = { tier: 'act', label: 'press Enter', target: { kind: 'page-key', key: 'Enter' } }

describe('effectOf — Korean and English effect words', () => {
  it.each([
    ['결제하기', 'pay'],
    ['50,000원 구매하기', 'pay'],
    ['주문하기', 'pay'],
    ['송금', 'pay'],
    ['정기결제 신청', 'pay'],
    ['Pay now', 'pay'],
    ['Place order', 'pay'],
    ['메시지 보내기', 'contact'],
    ['댓글 등록', 'contact'],
    ['답장', 'contact'],
    ['Send', 'contact'],
    ['Reply all', 'contact'],
    ['삭제', 'delete'],
    ['회원 탈퇴', 'delete'],
    ['구독 해지', 'delete'],
    ['Delete post', 'delete'],
    ['Unsubscribe', 'delete'],
    ['Cancel subscription', 'delete'],
  ])('%s -> %s', (text, effect) => {
    expect(effectOf(text)).toBe(effect)
  })

  it('plain navigation words have no effect', () => {
    expect(effectOf('다음', '검색', 'Next', 'Search', 'click e7')).toBeUndefined()
  })

  it('the strongest effect wins (cancel a payment is still money)', () => {
    expect(effectOf('결제 취소')).toBe('pay')
  })
})

describe('parseAmountKrw', () => {
  it.each([
    ['Pay 50,000 won', 50_000],
    ['₩12,900 결제', 12_900],
    ['32,000원 결제하기', 32_000],
    ['5만원 충전', 50_000],
    ['결제하기', undefined],
  ])('%s -> %s', (label, amount) => {
    expect(parseAmountKrw(label)).toBe(amount)
  })
})

describe('defaultClassify — from the live target', () => {
  it('a click on "e7" reads the live element name, not the label', () => {
    const r = defaultClassify(click('e7'), {
      described: {
        found: true,
        tag: 'button',
        role: 'button',
        name: '32,000원 결제하기',
        origin: 'https://shop.kr',
      },
    })
    expect(r).toMatchObject({ tier: 'pay', amountKrw: 32_000, target: { name: '32,000원 결제하기' } })
  })

  it('a pay button with no amount stays pay with the amount unknown', () => {
    const r = defaultClassify(click('e7'), { described: { found: true, tag: 'button', name: 'Buy now' } })
    expect(r.tier).toBe('pay')
    expect(r.amountKrw).toBeUndefined()
  })

  it('a submit button reads its form action', () => {
    const r = defaultClassify(click('e3'), {
      described: {
        found: true,
        tag: 'button',
        type: 'submit',
        name: 'OK',
        form: { action: 'https://x.kr/account/delete' },
      },
    })
    expect(r.tier).toBe('delete')
  })

  it('an unnamed icon button reads the text around it', () => {
    const r = defaultClassify(click('e9'), {
      described: { found: true, tag: 'button', name: '', near: '메시지 보내기' },
    })
    expect(r.tier).toBe('contact')
  })

  it('falls back to the snapshot node when the page cannot describe', () => {
    const r = defaultClassify(click('e2'), {
      snapshot: { url: 'https://x.kr', title: '', nodes: [{ ref: 'e2', role: 'button', name: '삭제' }] },
    })
    expect(r.tier).toBe('delete')
  })

  it("Enter classifies by the focused field's form submit button", () => {
    const r = defaultClassify(enter, {
      described: { found: true, tag: 'input', name: '', form: { submit: '댓글 등록', action: '/comments' } },
    })
    expect(r.tier).toBe('contact')
  })

  it('Enter with no live description falls back to the field last typed into', () => {
    const r = defaultClassify(enter, {
      focusRef: 'e4',
      snapshot: {
        url: 'https://x.kr',
        title: '',
        nodes: [{ ref: 'e4', role: 'textbox', name: 'Reply to Jisoo' }],
      },
    })
    expect(r.tier).toBe('contact')
  })

  it('a write fetch to a pay endpoint is pay; a plain write fetch stays contact', () => {
    const post = (url: string): GatedAction => ({
      tier: 'contact',
      label: `fetch POST ${url}`,
      target: { kind: 'page-fetch', method: 'POST', url },
    })
    expect(defaultClassify(post('https://x.kr/api/checkout'), {}).tier).toBe('pay')
    expect(defaultClassify(post('https://x.kr/api/notes'), {}).tier).toBe('contact')
  })

  it('never lowers the sandbox tier', () => {
    const r = defaultClassify(
      { ...click('e1'), tier: 'contact' },
      { described: { found: true, name: 'Next' } },
    )
    expect(r.tier).toBe('contact')
  })
})
