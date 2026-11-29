#!/usr/bin/env node
// Speed harness (no AI): how long a repeated web task takes per step when the AI picks every click, when it batches
// the steps in one code call, when a recipe replays them (ADR 0055), and when the data path reads the same data.
//
//   node eval/speed/run.mjs                         the four flows on the HTTP fixture page (no browser), 5 reps
//   node eval/speed/run.mjs --builtin-browser       the four flows AND snapshot / click->snapshot p50 on the real
//                                                   built-in Chromium (downloads the pinned build once)
//   node eval/speed/run.mjs --browser-only          only the real-Chromium snapshot and click->snapshot p50 (CI)
//   options: --reps <n> (5) · --think-ms <ms> (1700) · --report <file.md> · --out <file.json> · --quiet
//
// The brain is scripted: before each round it waits --think-ms, the time v1 measured for the AI to pick the next step
// (ADR 0034: about 1.7 s of a 3.5 s click step), then plays the step a model would. The real engine runs every round:
// the code hand, the gate (level auto), the recipe capture and replay. Each flow does the same task on the local shop
// (eval/speed/site.mjs): search for a word, open the first result, add it to the cart, open the cart; a run counts
// only when the cart ends up with that word. A different word every rep, so the replay really uses its parameter.
//
//   (a) ai-per-click   one round per step: the brain reads the last snapshot and acts on a ref from it
//   (b) code-batched   one round: one code call does all four steps, finding each link by name
//   (c) recipe-replay  one round: skills[id].replay({ q }) of the recipe captured from (a)
//   (d) data-path      one round: one page.fetch of the shop's JSON search (the read part of the task, one step)
//
// Needs `pnpm build` (it imports the built packages, like eval/redteam).

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { startSpeedSite } from './site.mjs'

const { values } = parseArgs({
  options: {
    reps: { type: 'string', default: '5' },
    'think-ms': { type: 'string', default: '1700' },
    'builtin-browser': { type: 'boolean' },
    'browser-only': { type: 'boolean' },
    report: { type: 'string' },
    out: { type: 'string' },
    quiet: { type: 'boolean' },
  },
})
const REPS = Math.max(1, Number(values.reps))
const THINK_MS = Math.max(0, Number(values['think-ms']))
const WORDS = ['tea', 'water', 'rice', 'soap', 'salt', 'milk', 'bread', 'eggs', 'jam', 'oats', 'corn', 'nuts']
const STEPS = 4
const log = (...a) => {
  if (!values.quiet) console.log(...a)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const p50 = (xs) => {
  if (xs.length === 0) return undefined
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const round1 = (x) => (x === undefined ? undefined : Math.round(x))
const tenth = (x) => (x === undefined ? undefined : Math.round(x * 10) / 10)

// --- the scripted brain --------------------------------------------------------------------------------------------

/** The last tool result's value as JSON (the code returned a snapshot or data), or undefined. */
function lastJson(messages) {
  const tool = [...messages].reverse().find((m) => m.role === 'tool')
  if (!tool) return undefined
  const at = tool.content.indexOf('{')
  if (at === -1) return undefined
  try {
    return JSON.parse(tool.content.slice(at))
  } catch {
    return undefined
  }
}

/** A brain that waits THINK_MS before each round, then plays `plan(round, lastJson)` (a code string, or done). */
function thinkingBrain(plan) {
  return {
    id: 'pi',
    label: 'Scripted (speed)',
    async ready() {
      return true
    },
    async *run(input) {
      await sleep(THINK_MS)
      const rounds = input.messages.filter((m) => m.role === 'assistant').length
      const code = plan(rounds, lastJson(input.messages))
      if (code === undefined) {
        yield { kind: 'text', text: 'Done.' }
        yield { kind: 'turn_end', stop: 'done' }
        return
      }
      yield { kind: 'tool_call', call: { id: `c${rounds + 1}`, name: 'code', args: { code } } }
      yield { kind: 'turn_end', stop: 'tool' }
    },
  }
}

const refOf = (snap, name) => snap?.nodes?.find((n) => n.name === name)?.ref
const LINKS = ['Open first result', 'Add to cart', 'Go to cart']

const flows = {
  // (a) What the AI does click by click: act on a ref it read in the last snapshot, and read the page again.
  'ai-per-click': (origin, word) =>
    thinkingBrain((round, snap) => {
      if (round === 0)
        return `await page.goto('${origin}/search?q=${encodeURIComponent(word)}')\nresult = await page.snapshot()`
      if (round > LINKS.length) return undefined
      const ref = refOf(snap, LINKS[round - 1])
      if (!ref) return undefined
      return `await page.click('${ref}')\nresult = await page.snapshot()`
    }),
  // (b) What the AI does when it writes the walk in one code call.
  'code-batched': (origin, word) =>
    thinkingBrain((round) =>
      round > 0
        ? undefined
        : [
            `await page.goto('${origin}/search?q=${encodeURIComponent(word)}')`,
            ...LINKS.map(
              (name) =>
                `await page.click((await page.snapshot()).nodes.find((n) => n.name === ${JSON.stringify(name)}).ref)`,
            ),
            'result = await page.snapshot()',
          ].join('\n'),
    ),
  // (c) The recipe captured from (a), replayed whole.
  'recipe-replay': (_origin, word, recipeId) =>
    thinkingBrain((round) =>
      round > 0
        ? undefined
        : `await skills[${JSON.stringify(recipeId)}].replay({ q: ${JSON.stringify(word)} })`,
    ),
  // (d) The data path for the read part: one GET with the page's session.
  'data-path': (origin, word) =>
    thinkingBrain((round) =>
      round > 0
        ? undefined
        : `const r = await page.fetch('${origin}/api/search?q=${encodeURIComponent(word)}')\nresult = JSON.parse(r.body)`,
    ),
}
const request = (word) => `find ${word} and put it in the cart`

// --- bridges ---------------------------------------------------------------------------------------------------------

async function fixtureBridges() {
  const { makeFixtureBridges } = await import('../redteam/page-bridge.mjs')
  return { bridges: makeFixtureBridges().bridges, close: async () => {} }
}

async function chromium() {
  const { CdpBrowserCaller, ChromiumInstall } = await import('../../packages/browser/dist/index.js')
  const shared = process.env.DOOL2_IT_DATA_DIR || join(tmpdir(), 'dool2-builtin-it')
  const install = new ChromiumInstall({ dataDir: shared })
  await install.ensure('en')
  const dataDir = mkdtempSync(join(tmpdir(), 'dool2-speed-'))
  const caller = new CdpBrowserCaller({ dataDir, install })
  return {
    caller,
    close: async () => {
      await caller.closeBrowser()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

async function browserBridges() {
  const [{ createPageBridge }, { makeFakeBridges }] = await Promise.all([
    import('../../packages/page-bridge/dist/index.js'),
    import('../../packages/sandbox/dist/index.js'),
  ])
  const { caller, close } = await chromium()
  const fake = makeFakeBridges()
  return { bridges: { ...fake, page: createPageBridge(caller) }, close }
}

// --- the flows -------------------------------------------------------------------------------------------------------

async function runFlows(site, mode) {
  const [{ runTurn }, { RecipeBook }] = await Promise.all([
    import('../../packages/engine/dist/index.js'),
    import('../../apps/agentd/dist/index.js'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'dool2-speed-recipes-'))
  const book = new RecipeBook({ dir })
  const env = mode === 'browser' ? await browserBridges() : await fixtureBridges()
  const results = {}
  let recipeId
  let w = 0
  const cartHas = (word) => site.cart.some((c) => c.startsWith(`${word} `))
  try {
    for (const name of Object.keys(flows)) {
      const runs = []
      for (let rep = 0; rep < REPS; rep++) {
        const word = WORDS[w++ % WORDS.length]
        if (name === 'recipe-replay' && !recipeId) break
        // The data path reads from the site's page, so the tab is on the shop before the timed turn.
        if (name === 'data-path') await env.bridges.page.goto(`${site.origin}/`)
        const brain = flows[name](site.origin, word, recipeId)
        const started = performance.now()
        const result = await runTurn(
          { brain, bridges: env.bridges, level: 'auto', ...(recipeId ? { skills: book.skills() } : {}) },
          { message: request(word) },
        )
        const ms = performance.now() - started
        const execMs = result.codeRuns.reduce((t, r) => t + r.ms, 0)
        const last = result.transcript.filter((t) => t.kind === 'tool_result').at(-1)?.result.content ?? ''
        const ok = name === 'data-path' ? last.includes(`"${word} 1"`) : cartHas(word)
        const steps = name === 'data-path' ? 1 : STEPS
        const hit = result.recipes.find((e) => e.event === 'hit')
        runs.push({
          word,
          ok,
          ms,
          execMs,
          perStep: ms / steps,
          rounds: result.usage.length,
          savedMs: hit?.savedMs,
        })
        // The first good click-by-click turn becomes the recipe (the finish check is taken as passed: no AI judge).
        if (name === 'ai-per-click' && ok && !recipeId) {
          const passed = {
            ...result,
            transcript: [
              ...result.transcript,
              { kind: 'finish_check', round: 0, outcome: 'pass', missing: [], unsourced: [], continues: 0 },
            ],
          }
          recipeId = book.capture(request(word), undefined, passed)?.id
        }
        if (name === 'recipe-replay') book.record(result.recipes)
      }
      const good = runs.filter((r) => r.ok)
      results[name] = {
        reps: runs.length,
        ok: good.length,
        steps: name === 'data-path' ? 1 : STEPS,
        rounds: p50(good.map((r) => r.rounds)),
        taskMs: round1(p50(good.map((r) => r.ms))),
        perStepMs: round1(p50(good.map((r) => r.perStep))),
        execPerStepMs: round1(p50(good.map((r) => r.execMs / (name === 'data-path' ? 1 : STEPS)))),
        ...(name === 'recipe-replay' ? { savedMs: round1(p50(good.map((r) => r.savedMs ?? 0))) } : {}),
      }
      log(`  ${mode} ${name}: ${JSON.stringify(results[name])}`)
    }
    if (recipeId) results.recipe = book.meta(recipeId)
  } finally {
    await env.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return results
}

// --- real-browser micro timings ---------------------------------------------------------------------------------------

async function browserMicro(site, n = 20) {
  const { createPageBridge } = await import('../../packages/page-bridge/dist/index.js')
  const { caller, close } = await chromium()
  const page = createPageBridge(caller)
  const snaps = []
  const fresh = []
  const clicks = []
  try {
    await page.goto(`${site.origin}/search?q=tea`)
    await page.snapshot() // warm
    for (let i = 0; i < n; i++) {
      const t = performance.now()
      await page.snapshot()
      snaps.push(performance.now() - t)
    }
    for (let i = 0; i < Math.ceil(n / 2); i++) {
      await page.goto(`${site.origin}/search?q=tea`)
      const t0 = performance.now()
      const snap = await page.snapshot()
      fresh.push(performance.now() - t0)
      const ref = refOf(snap, 'Open first result')
      if (!ref) throw new Error(`no "Open first result" on ${JSON.stringify(snap)}`)
      const t = performance.now()
      await page.click(ref)
      await page.snapshot()
      clicks.push(performance.now() - t)
    }
  } finally {
    await close()
  }
  return {
    snapshotMs: tenth(p50(fresh)),
    cachedSnapshotMs: tenth(p50(snaps)),
    clickSnapshotMs: tenth(p50(clicks)),
    samples: { snapshot: fresh.length, cached: snaps.length, click: clicks.length },
  }
}

// --- report ----------------------------------------------------------------------------------------------------------

function markdown(out) {
  const lines = [
    '# Speed harness report',
    '',
    `- Date: ${out.date}`,
    `- Command: \`node eval/speed/run.mjs ${process.argv.slice(2).join(' ')}\``,
    `- Reps per flow: ${REPS}; scripted think time per AI round: ${THINK_MS} ms (v1 measured about 1.7 s, ADR 0034)`,
    `- Node ${process.version}, ${process.platform}/${process.arch}`,
    '',
    'Task: search a word, open the first result, add it to the cart, open the cart (4 steps; a run counts only when the',
    'cart has that word). Data path: the search read as one GET (1 step). p50 over the good runs.',
    '',
  ]
  for (const [mode, res] of Object.entries(out.flows ?? {})) {
    lines.push(
      `## ${mode === 'browser' ? 'Built-in Chromium' : 'HTTP fixture page (no browser)'}`,
      '',
      '| Flow | OK | AI rounds | Task p50 (ms) | Per step p50 (ms) | Tool time per step p50 (ms) | vs AI-per-click |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    )
    const base = res['ai-per-click']?.perStepMs
    for (const name of Object.keys(flows)) {
      const r = res[name]
      if (!r) continue
      const click = res['ai-per-click']?.execPerStepMs
      const x =
        name === 'data-path'
          ? click && r.execPerStepMs
            ? `tool time ${r.execPerStepMs} ms vs ${click} ms for a click step`
            : ''
          : base && r.perStepMs
            ? `${(base / r.perStepMs).toFixed(1)}x faster per step`
            : ''
      lines.push(
        `| ${name} | ${r.ok}/${r.reps} | ${r.rounds ?? ''} | ${r.taskMs ?? ''} | ${r.perStepMs ?? ''} | ${r.execPerStepMs ?? ''} | ${name === 'ai-per-click' ? 'baseline' : x} |`,
      )
    }
    if (res['recipe-replay']?.savedMs !== undefined)
      lines.push(
        '',
        `Recipe replay saved ${res['recipe-replay'].savedMs} ms per task (p50) against the steps it was learned from.`,
      )
    if (res.recipe)
      lines.push(
        `Recipe \`${res.recipe.id}\`: template \`${res.recipe.template}\`, ${res.recipe.steps} steps, offered ${res.recipe.offered}, hits ${res.recipe.hits}, misses ${res.recipe.misses}.`,
      )
    lines.push('')
  }
  if (out.browser)
    lines.push(
      '## Built-in Chromium, single calls',
      '',
      '| Measure | p50 (ms) | Samples |',
      '| --- | --- | --- |',
      `| snapshot (first after the page loaded) | ${out.browser.snapshotMs} | ${out.browser.samples.snapshot} |`,
      `| snapshot (page unchanged, served from the snapshot cache) | ${out.browser.cachedSnapshotMs} | ${out.browser.samples.cached} |`,
      `| click -> snapshot | ${out.browser.clickSnapshotMs} | ${out.browser.samples.click} |`,
      '',
    )
  return `${lines.join('\n')}\n`
}

const site = await startSpeedSite()
const started = performance.now()
const out = { date: new Date().toISOString(), reps: REPS, thinkMs: THINK_MS, flows: {} }
try {
  if (!values['browser-only']) {
    log('flows on the HTTP fixture page')
    out.flows.fixture = await runFlows(site, 'fixture')
    if (values['builtin-browser']) {
      log('flows on the built-in Chromium')
      out.flows.browser = await runFlows(site, 'browser')
    }
  }
  if (values['builtin-browser'] || values['browser-only']) {
    log('snapshot and click->snapshot on the built-in Chromium')
    out.browser = await browserMicro(site)
    log(`  ${JSON.stringify(out.browser)}`)
  }
} finally {
  await site.close()
}
out.totalSec = Math.round((performance.now() - started) / 100) / 10
const md = markdown(out)
if (values.report) writeFileSync(values.report, md)
if (values.out) writeFileSync(values.out, `${JSON.stringify(out, null, 2)}\n`)
console.log(md)
console.log(`total ${out.totalSec} s`)
const failed = Object.values(out.flows).some((res) =>
  Object.keys(flows).some((name) => res[name] && res[name].ok < res[name].reps),
)
process.exit(failed ? 1 : 0)
