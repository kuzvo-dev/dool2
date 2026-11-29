import { parseSkillData, parseSkillFunction, parseSkillRisk, raiseTier } from '@dool2/skill-sdk'
import { describe, expect, it } from 'vitest'
import { draftSkillFiles } from './extras-draft.js'
import type { CapturedApiCall } from './recording.js'

const calls: CapturedApiCall[] = [
  {
    method: 'GET',
    url: 'https://api.shop.test/api/v1/orders/20261129001/items',
    headers: { 'X-Shop-Target': '' },
    status: 200,
    contentType: 'application/json',
    queryNames: ['page', 'size'],
  },
  {
    method: 'GET',
    url: 'https://api.shop.test/api/v1/cart',
    status: 200,
    contentType: 'application/json; charset=utf-8',
  },
  { method: 'GET', url: 'https://api.shop.test/api/v1/banner', status: 200, contentType: 'text/html' },
  { method: 'POST', url: 'https://api.shop.test/api/v1/checkout/pay', status: 200 },
  { method: 'DELETE', url: 'https://api.shop.test/api/v1/cart/123456', status: 204 },
]

describe('draftSkillFiles', () => {
  const files = draftSkillFiles('www.shop.test', calls)

  it('drafts one runnable function per JSON GET, with path ids and query names as inputs', () => {
    expect(Object.keys(files).sort()).toEqual([
      'data.json',
      'functions/cart.js',
      'functions/ordersItems.js',
      'risk.json',
    ])
    const src = files['functions/ordersItems.js'] ?? ''
    const fn = parseSkillFunction('ordersItems.js', src)
    expect(fn.problems).toEqual([])
    expect(fn.fn?.draft).toBe(true)
    expect(src).toContain(
      'https://api.shop.test/api/v1/orders/{{id|url}}/items?{{#page}}page={{page|url}}&{{/page}}',
    )
    expect(src).not.toContain('20261129001')
    expect(() => new Function(`${src}\nreturn ordersItems`)).not.toThrow()
  })

  it('lists the data paths with header names only', () => {
    const data = parseSkillData(JSON.parse(files['data.json'] ?? '{}'))
    expect(data.problems).toEqual([])
    expect(data.data?.paths[0]).toMatchObject({
      name: 'ordersItems',
      url: 'https://api.shop.test/api/v1/orders/*/items',
      headers: ['X-Shop-Target'],
    })
  })

  it('makes the endpoints the page wrote to raise the gate tier (pay for a pay path, delete for DELETE)', () => {
    const risk = parseSkillRisk(JSON.parse(files['risk.json'] ?? '{}'))
    expect(risk.problems).toEqual([])
    const tier = (url: string) =>
      raiseTier({ tier: 'contact', targetUrl: url }, risk.risk ? [risk.risk] : []).tier
    expect(tier('https://api.shop.test/api/v1/checkout/pay')).toBe('pay')
    expect(tier('https://api.shop.test/api/v1/cart/999999')).toBe('delete')
  })

  it('drafts nothing extra from a recording without API calls', () => {
    expect(draftSkillFiles('shop.test', [])).toEqual({})
  })
})
