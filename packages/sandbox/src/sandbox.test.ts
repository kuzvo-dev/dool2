import type { GatedAction } from '@dool2/core'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFakeBridges } from './fakes.js'
import { Sandbox } from './sandbox.js'

const boxes: Sandbox[] = []

function sandbox(onAction?: (a: GatedAction) => void | Promise<void>): Sandbox {
  const box = new Sandbox({
    bridges: makeFakeBridges(),
    // Short time limit so the runaway test is quick.
    limits: { timeMs: 1_000 },
    ...(onAction ? { onAction } : {}),
  })
  boxes.push(box)
  return box
}

afterEach(() => {
  for (const b of boxes.splice(0)) b.dispose()
})

describe('Sandbox', () => {
  it('hands __dool2_note data to onNote only when it is set, and nothing back to the code', async () => {
    const notes: unknown[] = []
    const box = new Sandbox({ bridges: makeFakeBridges(), onNote: (n, run) => notes.push({ n, id: run.id }) })
    boxes.push(box)
    const r = await box.run('__dool2_note({ event: "hit", ms: 3 })', { id: 'c1' })
    expect(r.ok).toBe(true)
    expect(r.value).toBeUndefined()
    await box.run('__dool2_note({ big: "x".repeat(5000) })')
    expect(notes).toEqual([{ n: { event: 'hit', ms: 3 }, id: 'c1' }])
    const plain = sandbox()
    expect((await plain.run('typeof __dool2_note')).value).toBe('undefined')
  })

  it('an optional hand the host did not attach says so; an attached one is gated by tier (ADR 0074)', async () => {
    const plain = sandbox()
    const r = await plain.run('await routines.list()')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('routines is not available in this session')
    const seen: GatedAction[] = []
    const box = new Sandbox({
      bridges: {
        ...makeFakeBridges(),
        routines: {
          list: async () => [],
          add: async (x) => ({ id: 'r1', enabled: true, ...x }),
          update: async (id) => ({ id, rrule: 'FREQ=DAILY', prompt: 'p', enabled: false }),
          remove: async () => {},
        },
      },
      onAction: (a) => {
        seen.push(a)
      },
    })
    boxes.push(box)
    await box.run(
      'await routines.list(); await routines.add({ rrule: "FREQ=DAILY", prompt: "news" }); await routines.remove("r1")',
    )
    expect(seen.map((a) => a.tier)).toEqual(['act', 'delete'])
    expect(seen[0]?.label).toBe('add routine FREQ=DAILY: news')
  })

  it('evaluates an expression and captures console output', async () => {
    const box = sandbox()
    const r = await box.run('1 + 1')
    expect(r.ok).toBe(true)
    expect(r.value).toBe(2)

    const logged = await box.run("console.log('hello', 42)")
    expect(logged.ok).toBe(true)
    expect(logged.printed).toEqual(['hello 42'])
  })

  it('stops a runaway with a clear time-limit error', async () => {
    const box = sandbox()
    const r = await box.run('while (true) {}')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Stopped after/)
    // It must not hang much past the limit.
    expect(r.ms).toBeLessThan(5_000)
  })

  it('throws when writing to a host object (read-only)', async () => {
    const box = sandbox()
    const r = await box.run('page.snapshot = 1')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/host objects are read-only/)
  })

  it('blocks constructor and __proto__ access on host objects', async () => {
    const box = sandbox()
    const a = await box.run('page.constructor')
    expect(a.ok).toBe(false)
    expect(a.error).toMatch(/host objects are read-only/)

    const b = await box.run('vault.__proto__')
    expect(b.ok).toBe(false)
    expect(b.error).toMatch(/host objects are read-only/)

    const c = await box.run('page.prototype')
    expect(c.ok).toBe(false)
    expect(c.error).toMatch(/host objects are read-only/)
  })

  it('calls a fake page.snapshot() bridge and returns its data', async () => {
    const box = sandbox()
    const r = await box.run('await page.snapshot()')
    expect(r.ok).toBe(true)
    const snap = r.value as { url: string; nodes: unknown[] }
    expect(snap.url).toBe('https://example.com/login')
    expect(snap.nodes).toHaveLength(2)
  })

  it('returns only masked vault summaries, never a secret value', async () => {
    const box = sandbox()
    const r = await box.run('await vault.listItems()')
    expect(r.ok).toBe(true)
    const items = r.value as Array<Record<string, unknown>>
    expect(items[0]).toEqual({ id: 'v1', site: 'naver.com', username: 'user@example.com', hasTotp: true })
    // No field carries a secret.
    for (const item of items) {
      const keys = Object.keys(item).sort()
      expect(keys).toEqual(['hasTotp', 'id', 'site', 'username'])
      expect(JSON.stringify(item)).not.toMatch(/password|secret|totpSeed|card/i)
    }
  })

  it('keeps scope across calls within one session', async () => {
    const box = sandbox()
    const first = await box.run('counter = 40')
    expect(first.value).toBe(40)
    const second = await box.run('counter + 2')
    expect(second.ok).toBe(true)
    expect(second.value).toBe(42)
  })

  it('reports an acting call to the gate seam with a tier and label', async () => {
    const seen: GatedAction[] = []
    const box = sandbox((a) => {
      seen.push(a)
    })
    const r = await box.run("await vault.fillLogin('v1')")
    expect(r.ok).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ tier: 'act', label: 'fill login v1' })
  })

  it('does not report a read-only call to the gate seam', async () => {
    const seen: GatedAction[] = []
    const box = sandbox((a) => {
      seen.push(a)
    })
    const r = await box.run('await page.snapshot()')
    expect(r.ok).toBe(true)
    expect(seen).toHaveLength(0)
  })

  it('lets the gate seam stop an action by throwing', async () => {
    const box = sandbox(() => {
      throw new Error('gate: signature required')
    })
    const r = await box.run("await page.click('e2')")
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/signature required/)
  })

  it('collects image references from display(), not inline bytes', async () => {
    const box = sandbox()
    const r = await box.run("display({ id: 'img-1', alt: 'the cart' }); display('img-2')")
    expect(r.ok).toBe(true)
    expect(r.images).toEqual([{ id: 'img-1', alt: 'the cart' }, { id: 'img-2' }])
  })

  it('refuses an acting call whose gate settles after the run deadline', async () => {
    const bridges = makeFakeBridges()
    let release: () => void = () => {}
    const gateDone = new Promise<void>((resolve) => {
      release = resolve
    })
    const box = new Sandbox({
      bridges,
      limits: { timeMs: 200 },
      // A slow gate (a phone card, a live page lookup) that only clears after the run already timed out.
      onAction: () => new Promise<void>((resolve) => setTimeout(() => (resolve(), release()), 400)),
    })
    boxes.push(box)
    const r = await box.run("await page.click('e2')")
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/Stopped after/)
    await gateDone
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(bridges.calls).not.toContain('page.click:e2')
  })

  it('refuses an acting call that a timed-out run would make later, even during the next run', async () => {
    const bridges = makeFakeBridges()
    const box = new Sandbox({ bridges, limits: { timeMs: 200 } })
    boxes.push(box)
    // The snapshot is slow, so the run times out while awaiting it; its continuation would click afterwards.
    const slow = bridges.page.snapshot.bind(bridges.page)
    bridges.page.snapshot = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return slow()
    }
    const r = await box.run("await page.snapshot(); await page.click('e2')")
    expect(r.ok).toBe(false)
    const next = await box.run('await new Promise((resolve) => resolve(1)); 2')
    expect(next.ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 500))
    await box.run('3')
    expect(bridges.calls).not.toContain('page.click:e2')
  })

  it('passes the run id to the gate and serializes concurrent runs', async () => {
    const ids: string[] = []
    const box = sandbox((_a, run) => {
      ids.push(run.id)
    })
    const [a, b] = await Promise.all([
      box.run("(await page.click('e1'), 'a')", { id: 'call-a' }),
      box.run("(await page.click('e2'), 'b')", { id: 'call-b' }),
    ])
    expect(a.value).toBe('a')
    expect(b.value).toBe('b')
    expect(ids).toEqual(['call-a', 'call-b'])
  })
})

describe('Sandbox statement snippets', () => {
  it('returns what a multi-statement snippet returns', async () => {
    const box = sandbox()
    const r = await box.run('const a = 2\nconst b = 3\nreturn a * b')
    expect(r).toMatchObject({ ok: true, value: 6 })
    const early = await box.run('const n = 5\nif (n > 1) {\n  return "big"\n}\nreturn "small"')
    expect(early.value).toBe('big')
  })

  it('awaits a bridge and returns from the same snippet', async () => {
    const box = sandbox()
    const r = await box.run(
      'const snap = await page.snapshot()\nconsole.log(snap.url)\nreturn snap.nodes.length',
    )
    expect(r).toMatchObject({ ok: true, value: 2, printed: ['https://example.com/login'] })
  })

  it('returns the last expression when there is no return', async () => {
    const box = sandbox()
    expect((await box.run('const xs = [1, 2, 3]\nxs.map((x) => x * 2)')).value).toEqual([2, 4, 6])
    expect((await box.run('let s = 0; for (const x of [1, 2]) s += x; s;')).value).toBe(3)
    // A chained call over several lines is one expression.
    expect((await box.run('const ys = [3, 1, 2]\nys\n  .slice()\n  .sort()')).value).toEqual([1, 2, 3])
    expect((await box.run('const t = await page.snapshot()\n;({ url: t.url })')).value).toEqual({
      url: 'https://example.com/login',
    })
    // A last statement that is not an expression has no value; `result` still works as the explicit channel.
    expect((await box.run('const q = 1\nif (q) { console.log("x") }')).value).toBeUndefined()
    expect((await box.run('const w = 4\nresult = w + 1\nconsole.log("done")')).value).toBe(5)
  })

  it('keeps top-level declarations across calls, without letting a const change', async () => {
    const box = sandbox()
    await box.run(
      'const base = 10\nlet hits = 1\nfunction twice(x) { return x * 2 }\nconst { a, b: [c] } = { a: 1, b: [2] }',
    )
    const r = await box.run('hits += 1\ntwice(base) + hits + a + c')
    expect(r).toMatchObject({ ok: true, value: 25 })
    // Redeclaring in a later call is fine and replaces the old value.
    await box.run('const base = 1\nconsole.log(base)')
    expect((await box.run('base')).value).toBe(1)
    const frozen = await box.run('base = 2')
    expect(frozen.ok).toBe(false)
    // Names inside blocks stay in the block, and a declaration cannot replace a host bridge for later calls.
    await box.run('{ let inner = 1 }\nconst page = 1\nconsole.log(page)')
    expect((await box.run('typeof inner')).value).toBe('undefined')
    expect((await box.run('typeof page.snapshot')).value).toBe('function')
  })

  it('reports the snippet line of an error', async () => {
    const box = sandbox()
    const runtime = await box.run('const a = 1\nconst b = null\nreturn b.x')
    expect(runtime.ok).toBe(false)
    expect(runtime.error).toMatch(/TypeError: .* \(line 3\)$/)
    const syntax = await box.run('const a = 1\nconst b = (\nreturn a')
    expect(syntax.ok).toBe(false)
    expect(syntax.error).toMatch(/SyntaxError: .*\(line 3\)$/)
  })
})
