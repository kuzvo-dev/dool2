import { parseSkillFunction, parseSkillMarkdown, parseSkillRisk } from '@dool2/skill-sdk'
import { describe, expect, it } from 'vitest'
import {
  captureRecipe,
  pagePattern,
  type RecipeRun,
  requestCandidates,
  scanStringLiterals,
} from './recipe.js'

const run = (code: string, extra: Partial<RecipeRun> = {}): RecipeRun => ({
  code,
  ok: true,
  startedAt: 1_000,
  ms: 100,
  acts: 0,
  refs: {},
  risky: [],
  ...extra,
})

const turn = (runs: RecipeRun[], request = '물티슈 찾아서 장바구니에 담아줘') => ({
  request,
  finish: 'pass' as const,
  runs,
  now: 5_000,
})

describe('requestCandidates', () => {
  it('offers phrases, words, and Hangul words without a trailing particle, longest first', () => {
    const c = requestCandidates('무선 청소기를 찾아줘')
    expect(c).toContain('무선 청소기')
    expect(c).toContain('청소기')
    expect(c.indexOf('무선 청소기')).toBeLessThan(c.indexOf('청소기'))
  })

  it('keeps a quoted phrase whole', () => {
    expect(requestCandidates('search "red shoes" please')).toContain('red shoes')
  })
})

describe('scanStringLiterals', () => {
  it('finds strings and skips comments', () => {
    const lits = scanStringLiterals(`// 'not this'\nawait page.click("e1"); const u = 'a\\'b'`)
    expect(lits.map((l) => l.value)).toEqual(['e1', "a'b"])
  })
})

describe('pagePattern', () => {
  it('drops the query and turns id-like parts into *', () => {
    expect(pagePattern('https://shop.test/item/123456?ref=x')).toBe('https://shop.test/item/*')
  })
})

describe('captureRecipe', () => {
  const runs = [
    run(`await page.goto('https://shop.test/search?q=${encodeURIComponent('물티슈')}')`, { acts: 1 }),
    run('return await page.snapshot()', { startedAt: 1_200 }),
    run(`await page.click('e7')`, {
      acts: 1,
      startedAt: 3_000,
      ms: 200,
      refs: { e7: { role: 'button', name: 'Add to cart', url: 'https://shop.test/search?q=x' } },
    }),
  ]

  it('keeps the steps, finds the refs again by role and name, and turns request words into parameters', () => {
    const r = captureRecipe(turn(runs))
    expect(r).toBeDefined()
    if (!r) return
    expect(r.id).toMatch(/^recipe-shop-test-[0-9a-f]{8}$/)
    expect(r.meta.steps).toBe(2) // the look-around snapshot in the middle is dropped
    expect(r.meta.params).toEqual([{ name: 'q', example: '물티슈' }])
    expect(r.meta.template).toBe('{q} 찾아서 장바구니에 담아줘')
    expect(r.meta.baselineMs).toBe(2_200)
    const src = r.files['functions/replay.js'] ?? ''
    expect(src).toContain('{encodeURIComponent(args.q)}')
    expect(src).toContain(
      `await __rx.ref('e7', {"role":"button","name":"Add to cart","url":"https://shop.test/search"})`,
    )
    const fn = parseSkillFunction('replay.js', src)
    expect(fn.problems).toEqual([])
    expect(fn.fn?.recipe).toBe(true)
    expect(fn.fn?.draft).toBe(true)
    // Compiles as a function body.
    expect(() => new Function(`${src}\nreturn replay`)).not.toThrow()
    const md = parseSkillMarkdown(r.files['SKILL.md'] ?? '')
    expect(md.frontmatter.status).toBe('draft')
    expect(md.frontmatter.autoInject?.url).toEqual(['*.shop.test', '*.shop.test/*'])
    expect(md.frontmatter.autoInject?.keywords).toContain('장바구니에')
  })

  it('dedupes by site + intent: another word for the same request gets the same id, and counts carry over', () => {
    const a = captureRecipe(turn(runs))
    const other = runs.map((r) => ({
      ...r,
      code: r.code.replace(encodeURIComponent('물티슈'), encodeURIComponent('생수')),
    }))
    const b = captureRecipe(turn(other, '생수 찾아서 장바구니에 담아줘'), a?.meta)
    expect(b?.id).toBe(a?.id)
    expect(b?.meta.seen).toBe(2)
    expect(b?.meta.requests).toHaveLength(2)
    const c = captureRecipe(turn(runs, '물티슈 리뷰 보여줘'))
    expect(c?.id).not.toBe(a?.id)
  })

  it('names a recipe on a local address after the whole address', () => {
    const local = runs.map((r) => ({
      ...r,
      code: r.code.replace('https://shop.test', 'http://127.0.0.1:8080'),
    }))
    const r = captureRecipe(turn(local))
    expect(r?.id).toMatch(/^recipe-127-0-0-1-[0-9a-f]{8}$/)
  })

  it('keeps nothing when the turn is not done or used the vault', () => {
    expect(captureRecipe({ ...turn(runs), finish: 'continue' })).toBeUndefined()
    expect(captureRecipe({ ...turn(runs), pendingApprovals: 1 })).toBeUndefined()
    expect(captureRecipe(turn([run('await vault.fillLogin("v1")', { acts: 1 }), ...runs]))).toBeUndefined()
    expect(captureRecipe(turn([run('1 + 1')]))).toBeUndefined()
  })

  it('writes raise-only risk points for steps the gate weighed above act', () => {
    const r = captureRecipe(
      turn([
        ...runs,
        run(`await page.click('e9')`, {
          acts: 1,
          risky: [{ tier: 'pay', name: 'Pay now', label: 'click e9' }],
        }),
      ]),
    )
    const risk = parseSkillRisk(JSON.parse(r?.files['risk.json'] ?? '{}'))
    expect(risk.problems).toEqual([])
    expect(risk.risk?.points[0]).toMatchObject({ effect: 'pay', on: '*.shop.test/*' })
  })
})
