import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, describe, expect, it } from 'vitest'
import {
  parseSkillBlock,
  parseSkillData,
  parseSkillFunction,
  parseSkillRecipe,
  parseSkillRisk,
  raiseTier,
  requestLikeness,
} from './extras.js'
import { loadSkillsFromDir, mergeSkillSources, SkillLibrary } from './loader.js'
import { buildSkillsPrelude, skillCallSyntax } from './prelude.js'
import { resolveSkills } from './resolve.js'

const ORDERS = `/**
 * 최근 주문 목록을 읽는다.
 * @draft
 */
async function orders(args = {}) {
  const s = kit.scope(args, { page: 0 })
  await page.goto(kit.fill('https://shop.example/orders?q={{item|url}}{{#year}}&y={{year}}{{/year}}', s))
  const screen = await kit.waitFor(page, '주문목록')
  if (kit.has(screen, '로그인')) return kit.stop('먼저 로그인해야 해요', s, { login: true })
  const found = await kit.embedded(page, undefined, { css: 'script#__NEXT_DATA__', pick: 'props.orders' })
  return { orders: kit.mapRows(found, { name: 'title', price: 'amount', link: 'https://shop.example/o/{{id}}' }) }
}
`

describe('parseSkillFunction', () => {
  it('accepts a named async function and reads its doc comment', () => {
    const { fn, problems } = parseSkillFunction('orders.js', ORDERS)
    expect(problems).toEqual([])
    expect(fn?.name).toBe('orders')
    expect(fn?.description).toBe('최근 주문 목록을 읽는다.')
    expect(fn?.draft).toBe(true)
  })

  it('rejects a file whose function name differs, module syntax, and bad file names', () => {
    expect(parseSkillFunction('orders.js', 'async function other() {}').problems[0]).toMatch(/must declare/)
    expect(parseSkillFunction('x.js', "import fs from 'fs'\nasync function x() {}").problems[0]).toMatch(
      /module syntax/,
    )
    expect(parseSkillFunction('Bad-Name.js', 'function x() {}').problems[0]).toMatch(/file name/)
  })
})

describe('parseSkillData / parseSkillRisk / parseSkillBlock', () => {
  it('keeps GET data paths and refuses other methods and header values', () => {
    const { data, problems } = parseSkillData({
      paths: [
        {
          name: 'orders',
          url: 'https://shop.example/api/orders',
          headers: ['x-requested-with'],
          pick: 'data',
        },
        { name: 'pay', url: 'https://shop.example/api/pay', method: 'POST' },
        { name: 'h', url: 'https://shop.example/api/h', headers: ['Authorization: Bearer x'] },
      ],
    })
    expect(data?.paths.map((p) => p.name)).toEqual(['orders', 'h'])
    expect(data?.paths[1]?.headers).toBeUndefined()
    expect(problems).toHaveLength(2)
  })

  it('only takes risk effects that raise a tier', () => {
    const { risk, problems } = parseSkillRisk({
      points: [
        { effect: 'pay', text: '결제하기|주문하기', amount: { text: '최종 결제 금액' } },
        { effect: 'read', text: '결제' },
        { effect: 'act', endpoint: 'shop.example/*' },
        { effect: 'contact' },
      ],
    })
    expect(risk?.points).toHaveLength(1)
    expect(problems).toHaveLength(3)
  })

  it('reads the block notes', () => {
    const { block, problems } = parseSkillBlock({
      engine: 'chrome',
      blocks: [{ text: 'Access Denied', note: 'site blocks automation browsers' }],
      loginMarkers: ['비밀번호 찾기'],
      minIntervalSec: 300,
      loginLifetimeMin: 60,
    })
    expect(problems).toEqual([])
    expect(block?.engine).toBe('chrome')
    expect(parseSkillBlock({ engine: 'fast', minIntervalSec: -1 }).problems).toHaveLength(2)
  })
})

describe('raiseTier', () => {
  const risk = parseSkillRisk({
    points: [
      { effect: 'pay', text: '결제하기', on: 'shop.example/checkout*' },
      { effect: 'delete', text: '회원 탈퇴' },
      { effect: 'contact', endpoint: 'shop.example/api/message/*' },
    ],
  }).risk
  const risks = risk ? [risk] : []

  it('raises an act to pay on the matched button, only on its page', () => {
    const on = raiseTier({ tier: 'act', name: '결제하기', pageUrl: 'https://shop.example/checkout/1' }, risks)
    expect(on.tier).toBe('pay')
    const off = raiseTier({ tier: 'act', name: '결제하기', pageUrl: 'https://shop.example/cart' }, risks)
    expect(off.tier).toBe('act')
  })

  it('matches endpoints and never lowers a tier', () => {
    expect(raiseTier({ tier: 'act', targetUrl: 'https://shop.example/api/message/send' }, risks).tier).toBe(
      'contact',
    )
    // A pay action that matches a lower point stays pay.
    expect(raiseTier({ tier: 'pay', name: '회원 탈퇴' }, risks).tier).toBe('pay')
    // Reads are never raised.
    expect(raiseTier({ tier: 'read', name: '결제하기' }, risks).tier).toBe('read')
  })
})

describe('skills prelude', () => {
  it('exposes resolved skill functions over the page bridge with the kit', async () => {
    const { fn } = parseSkillFunction('orders.js', ORDERS)
    const prelude = buildSkillsPrelude([{ id: 'shop', functions: fn ? [fn] : [] }, { id: 'empty' }])
    expect(prelude).toBeDefined()
    const calls: string[] = []
    const html =
      '<html><script id="__NEXT_DATA__" type="application/json">{"props":{"orders":[{"title":"세제","amount":19800,"id":7}]}}</script></html>'
    const page = {
      async goto(url: string) {
        calls.push(`goto ${url}`)
      },
      async snapshot() {
        return { url: 'https://shop.example/orders', title: '주문목록', nodes: [] }
      },
      async fetch(url: string) {
        calls.push(`fetch ${url}`)
        return { status: 200, headers: {}, body: html }
      },
    }
    const ctx: Record<string, unknown> = { page, vault: { secret: 1 } }
    runInNewContext(prelude ?? '', ctx)
    const skills = ctx.skills as Record<string, Record<string, (a: unknown) => Promise<unknown>>>
    expect(Object.keys(skills)).toEqual(['shop'])
    const out = await skills.shop?.orders?.({ item: '세제' })
    expect(out).toEqual({ orders: [{ name: '세제', price: 19800, link: 'https://shop.example/o/7' }] })
    expect(calls[0]).toBe(`goto https://shop.example/orders?q=${encodeURIComponent('세제')}`)
    expect(calls[1]).toBe('fetch https://shop.example/orders')
    expect(Object.isFrozen(skills)).toBe(true)
  })

  it('returns undefined when no resolved skill has functions, and quotes odd ids', () => {
    expect(buildSkillsPrelude([{ id: 'a' }])).toBeUndefined()
    expect(skillCallSyntax('coupang', 'orders')).toBe('skills.coupang.orders(args)')
    expect(skillCallSyntax('11st', 'orders')).toBe('skills["11st"].orders(args)')
  })
})

describe('loader with sibling files and trust levels', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-extras-'))
  const builtin = join(root, 'builtin')
  const pack = join(root, 'pack')
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const write = (dir: string, id: string, files: Record<string, string>, status?: string) => {
    mkdirSync(join(dir, id, 'functions'), { recursive: true })
    writeFileSync(
      join(dir, id, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${id} 스킬\nautoInject:\n  keywords: [${id}]\n${status ? `status: ${status}\n` : ''}---\n\n# ${id}\n`,
    )
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, id, f), text)
  }

  write(builtin, 'shop', { 'functions/orders.js': ORDERS })
  write(pack, 'shop', { 'risk.json': JSON.stringify({ points: [{ effect: 'pay', text: 'x' }] }) }, 'draft')
  write(
    pack,
    'mall',
    {
      'functions/orders.js': ORDERS,
      'functions/broken.js': 'async function broken( {',
      'data.json': '{ not json',
      'risk.json': JSON.stringify({ points: [{ effect: 'pay', text: '결제' }] }),
      'block.json': JSON.stringify({ engine: 'chrome', minIntervalSec: 60 }),
    },
    'draft',
  )

  it('loads functions, risk and block, and reports broken parts as issues', () => {
    const skills = loadSkillsFromDir(pack, { source: 'official-pack' })
    const mall = skills.find((s) => s.meta.id === 'mall')
    expect(mall?.meta.source).toBe('official-pack')
    expect(mall?.meta.status).toBe('draft')
    expect(mall?.functions?.map((f) => f.name)).toEqual(['orders'])
    expect(mall?.risk?.points).toHaveLength(1)
    expect(mall?.block?.engine).toBe('chrome')
    expect(mall?.issues?.some((i) => i.startsWith('functions/broken.js'))).toBe(true)
    expect(mall?.issues?.some((i) => i.startsWith('data.json'))).toBe(true)
  })

  it('lets a more trusted source win the same id', () => {
    const merged = mergeSkillSources([
      loadSkillsFromDir(pack, { source: 'official-pack' }),
      loadSkillsFromDir(builtin, { source: 'builtin' }),
    ])
    const shop = merged.find((s) => s.meta.id === 'shop')
    expect(shop?.meta.source).toBe('builtin')
    expect(shop?.risk).toBeUndefined()
    expect(merged.map((s) => s.meta.id)).toEqual(['mall', 'shop'])
  })

  it('ranks a draft below a stable skill with the same match', () => {
    const lib = new SkillLibrary([
      { dir: builtin, source: 'builtin' },
      { dir: pack, source: 'official-pack' },
    ])
    const metas = lib.skills().map((s) => ({ ...s.meta, autoInject: { keywords: ['쇼핑'] } }))
    const ranked = resolveSkills({ message: '쇼핑 주문' }, metas)
    expect(ranked[0]?.skill.id).toBe('shop')
    expect(ranked[1]?.score).toBeLessThan(ranked[0]?.score ?? 0)
  })

  it('reload() picks up a skill added after start', () => {
    const lib = new SkillLibrary([{ dir: pack, source: 'official-pack' }])
    const before = lib.skills().length
    const v = lib.version
    write(pack, 'later', {})
    expect(lib.reload()).toBe(before + 1)
    expect(lib.version).toBe(v + 1)
    expect(lib.skills().some((s) => s.meta.id === 'later')).toBe(true)
  })
})

describe('recipe.json and request likeness', () => {
  it('reads the template, requests, steps and baseline', () => {
    const r = parseSkillRecipe({
      template: '{q} 찾아줘',
      requests: ['물티슈 찾아줘', 3],
      steps: 2,
      baselineMs: 900,
    })
    expect(r.recipe).toEqual({
      template: '{q} 찾아줘',
      requests: ['물티슈 찾아줘'],
      steps: 2,
      baselineMs: 900,
    })
    expect(parseSkillRecipe({}).problems).toHaveLength(1)
  })

  it('reads Korean requests alike without splitting words', () => {
    expect(
      requestLikeness('생수 찾아서 장바구니에 담아줘', '물티슈 찾아서 장바구니에 담아줘'),
    ).toBeGreaterThan(0.6)
    expect(requestLikeness('내일 날씨 어때', '물티슈 찾아서 장바구니에 담아줘')).toBeLessThan(0.34)
  })
})
