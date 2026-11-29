// A mechanical check of converted skill functions: they compile into the sandbox prelude, and one translated v1
// lookup (coupang orders: page.goto -> snapshot read -> __NEXT_DATA__ via page.fetch -> mapRows) runs end to end
// against a fake page. This shows the translation is wired, not that the real site still answers this way.
import { runInNewContext } from 'node:vm'
import { buildSkillsPrelude } from '@dool2/skill-sdk'
import { describe, expect, it } from 'vitest'
import { loadBuiltinSkills } from './index.js'

const skills = loadBuiltinSkills()

describe('converted skill functions', () => {
  it('compile together into one prelude', () => {
    const prelude = buildSkillsPrelude(
      skills.map((s) => ({ id: s.meta.id, ...(s.functions ? { functions: s.functions } : {}) })),
    )
    expect(prelude).toBeDefined()
    const ctx: Record<string, unknown> = { page: {} }
    runInNewContext(prelude ?? '', ctx)
    const all = ctx.skills as Record<string, Record<string, unknown>>
    for (const s of skills)
      for (const f of s.functions ?? []) expect(typeof all[s.meta.id]?.[f.name]).toBe('function')
  })

  it('runs the translated coupang orders lookup against a fake page', async () => {
    const coupang = skills.find((s) => s.meta.id === 'coupang')
    expect(coupang?.functions?.some((f) => f.name === 'orders')).toBe(true)
    const prelude = buildSkillsPrelude([{ id: 'coupang', functions: coupang?.functions ?? [] }])
    const next = {
      props: {
        pageProps: {
          domains: {
            desktopOrder: {
              orderPagination: { hasPrev: false, hasNext: false },
              orderList: [
                {
                  orderId: 42,
                  orderedAt: 1794493572000,
                  deliveryGroupList: [
                    {
                      groupStatus: { status: 'FINAL_DELIVERY' },
                      productList: [
                        {
                          searchMatchingProduct: true,
                          vendorItemName: '생수 2L',
                          discountedUnitPrice: 9900,
                          quantity: 2,
                          productId: 7,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    }
    const visited: string[] = []
    const page = {
      async goto(url: string) {
        visited.push(url)
      },
      async snapshot() {
        return { url: 'https://mc.coupang.com/ssr/desktop/order/list', title: '주문목록', nodes: [] }
      },
      async fetch() {
        return {
          status: 200,
          headers: {},
          body: `<script id="__NEXT_DATA__">${JSON.stringify(next)}</script>`,
        }
      },
    }
    const ctx: Record<string, unknown> = { page }
    runInNewContext(prelude ?? '', ctx)
    const fns = (
      ctx.skills as Record<string, Record<string, (a: unknown) => Promise<Record<string, unknown>>>>
    ).coupang
    const out = await fns?.orders?.({ year: 2026 })
    expect(visited[0]).toContain('requestYear=2026')
    const orders = out?.orders as Record<string, unknown>[]
    expect(orders[0]?.order_id).toBe(42)
    expect(orders[0]?.items).toEqual(['생수 2L'])
    expect(orders[0]?.status).toEqual(['FINAL_DELIVERY'])
  })
})
