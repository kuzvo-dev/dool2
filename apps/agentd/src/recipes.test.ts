import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolCall } from '@dool2/core'
import { type EngineSkill, runTurn, scriptedBrain, type TurnResult } from '@dool2/engine'
import { type HostBridges, makeFakeBridges, type PageSnapshot } from '@dool2/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { RecipeBook } from './recipes.js'

/**
 * A small stateful shop: a search page whose result list puts an "Add to cart" button per item. Refs shift with the
 * list (a banner comes first on later visits), so a replay that reused the old ref literally would press the wrong
 * thing; the recipe must find the button again by role and name.
 */
function shop(opts: { banner?: boolean; renamed?: boolean } = {}): HostBridges & { log: string[] } {
  const fake = makeFakeBridges()
  const log: string[] = []
  let url = 'about:blank'
  const snapshot = (): PageSnapshot => {
    const q = new URL(url, 'https://shop.test').searchParams.get('q') ?? ''
    const nodes = [
      ...(opts.banner ? [{ ref: 'e1', role: 'link', name: 'Sale banner' }] : []),
      { ref: opts.banner ? 'e2' : 'e1', role: 'searchbox', name: 'Search' },
      { ref: opts.banner ? 'e3' : 'e2', role: 'button', name: opts.renamed ? 'Put in bag' : 'Add to cart' },
    ]
    return { url, title: `Results for ${q}`, nodes }
  }
  return {
    ...fake,
    log,
    page: {
      ...fake.page,
      async snapshot() {
        return snapshot()
      },
      async goto(u: string) {
        url = u
        log.push(`goto ${u}`)
      },
      async click(ref: string) {
        const node = snapshot().nodes.find((n) => n.ref === ref)
        log.push(`click ${node?.name ?? ref}`)
      },
    },
  }
}

const code = (id: string, src: string): ToolCall => ({ id, name: 'code', args: { code: src } })
const passed = (r: TurnResult): TurnResult => ({
  ...r,
  transcript: [
    ...r.transcript,
    { kind: 'finish_check', round: 1, outcome: 'pass', missing: [], unsourced: [], continues: 0 },
  ],
})

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function learn(): Promise<{ book: RecipeBook; id: string }> {
  dir = mkdtempSync(join(tmpdir(), 'dool2-recipes-'))
  const book = new RecipeBook({ dir })
  const bridges = shop()
  // The AI did it step by step: open the search, look, then press the button by the ref it saw.
  const brain = scriptedBrain([
    [
      {
        kind: 'tool_call',
        call: code('c1', `await page.goto('https://shop.test/search?q=${encodeURIComponent('wet wipes')}')`),
      },
      { kind: 'turn_end', stop: 'tool' },
    ],
    [
      { kind: 'tool_call', call: code('c2', 'return await page.snapshot()') },
      { kind: 'turn_end', stop: 'tool' },
    ],
    [
      { kind: 'tool_call', call: code('c3', `await page.click('e2'); result = 'added'`) },
      { kind: 'turn_end', stop: 'tool' },
    ],
    [
      { kind: 'text', text: 'Added.' },
      { kind: 'turn_end', stop: 'done' },
    ],
  ])
  const request = 'find "wet wipes" and add to cart'
  const result = passed(await runTurn({ brain, bridges, level: 'auto' }, { message: request }))
  const saved = book.capture(request, undefined, result)
  expect(saved).toMatchObject({ updated: false, steps: 2, params: ['q'] })
  return { book, id: saved?.id ?? '' }
}

function loadedSkills(): EngineSkill[] {
  return new RecipeBook({ dir }).skills()
}

async function replay(bridges: HostBridges, id: string, q: string): Promise<TurnResult> {
  const brain = scriptedBrain([
    [
      {
        kind: 'tool_call',
        call: code('r1', `await skills[${JSON.stringify(id)}].replay({ q: ${JSON.stringify(q)} })`),
      },
      { kind: 'turn_end', stop: 'tool' },
    ],
    [{ kind: 'turn_end', stop: 'done' }],
  ])
  return runTurn(
    { brain, bridges, level: 'auto', skills: loadedSkills() },
    { message: `find "${q}" and add to cart` },
  )
}

const output = (r: TurnResult): string =>
  r.transcript.flatMap((t) => (t.kind === 'tool_result' ? [t.result.content] : [])).join('\n')

describe('recipes: capture after a passed turn, replay whole', () => {
  it('captures the steps as a user-local skill and replays them with new words in one code call', async () => {
    const { book, id } = await learn()
    expect(readFileSync(join(dir, id, 'functions', 'replay.js'), 'utf8')).toContain('__rx.ref(')
    expect(book.meta(id)?.template).toBe('find "{q}" and add to cart')

    // On the next visit a banner shifts every ref by one; the recipe finds the button by its role and name.
    const bridges = shop({ banner: true })
    const r = await replay(bridges, id, 'water')
    expect(bridges.log).toEqual(['goto https://shop.test/search?q=water', 'click Add to cart'])
    expect(output(r)).toBe('added')
    // Offered on a request that reads like the one it was learned from, and the replay counted as a hit.
    expect(r.skillNote).toContain(`skills["${id}"].replay(args)`)
    expect(r.recipes.map((e) => e.event)).toEqual(['offered', 'hit'])
    const hit = r.recipes[1]
    expect(hit?.savedMs).toBeGreaterThanOrEqual(0)
    expect(book.record(r.recipes)).toEqual([])
    expect(book.meta(id)).toMatchObject({ offered: 1, hits: 1, misses: 0 })
    // A replay is not learned again as a new recipe.
    expect(book.capture('find "water" and add to cart', undefined, passed(r))).toBeUndefined()
    // Each acting step still went through the gate.
    expect(r.gateDecisions.map((d) => d.label)).toEqual(['goto https://shop.test/search?q=water', 'click e3'])
  })

  it('stops where the page differs and says what changed, so the AI carries on from there', async () => {
    const { id } = await learn()
    const bridges = shop({ renamed: true })
    const r = await replay(bridges, id, 'water')
    expect(bridges.log).toEqual(['goto https://shop.test/search?q=water'])
    const out = JSON.parse(output(r))
    expect(out).toMatchObject({ ok: false, recipe: 'stopped', step: 2, of: 2, changed: { kind: 'element' } })
    expect(out.page.names).toContain('Put in bag')
    expect(r.recipes.at(-1)).toMatchObject({ event: 'miss', step: 2, reason: 'element' })
  })

  it('offers a recipe only on a request that reads like it, and forgets one that keeps stopping', async () => {
    const { book, id } = await learn()
    const other = await runTurn(
      {
        brain: scriptedBrain([[{ kind: 'turn_end', stop: 'done' }]]),
        bridges: shop(),
        skills: book.skills(),
      },
      { message: 'what is the weather tomorrow', url: 'https://shop.test/' },
    )
    expect(other.recipes).toEqual([])
    expect(other.system).not.toContain(id)
    const miss = { event: 'miss' as const, id, step: 2, reason: 'element' }
    expect(book.record([miss, miss])).toEqual([])
    expect(book.record([miss])).toEqual([id])
    expect(book.skills()).toEqual([])
  })

  it('does not capture a turn the finish check did not pass', async () => {
    dir = mkdtempSync(join(tmpdir(), 'dool2-recipes-'))
    const book = new RecipeBook({ dir })
    const brain = scriptedBrain([
      [
        { kind: 'tool_call', call: code('c1', `await page.goto('https://shop.test/')`) },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])
    const result = await runTurn({ brain, bridges: shop(), level: 'auto' }, { message: 'open the shop' })
    expect(book.capture('open the shop', undefined, result)).toBeUndefined()
    expect(book.list()).toEqual([])
  })
})
