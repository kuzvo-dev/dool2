#!/usr/bin/env node
// The v2 loop runner: sends each scenario of the bank (eval/scenarios) to agentd with POST /message, reads the SSE
// turn events, handles approval cards per the scenario's policy, scores the run (eval/lib/score.mjs), and writes
// results.json plus a one-page report.md / report.html.
//
//   node scripts/loop/run.mjs --out <dir> [selection] [daemon] [options]
//
// Selection: --ids a,b · --category lookup,shopping · --n N (first N after filtering) · --scenarios <file.json>
//            (a list in the bank format instead of the bank)
// Daemon:    default: start `agentd serve` with its own empty data folder and the OFFLINE demo brain (no AI quota).
//            --brain claude|codex|pi   start it with a real brain instead (spends quota: run on the test PC only)
//            --model <id>              model for that brain
//            --builtin-browser         drive Dool2's own hidden Chromium (needed for real sites)
//            --api <file>              connect to a running daemon instead ({ "url", "token" }; or DOOL2_LOOP_API)
// Options:   --test-approvals          sign approval cards with a throwaway test phone key, for scenarios whose policy
//                                      is `approve` (local fixture pages only). Needs a daemon this runner started.
//            --fixtures-server         start the local fixture server (eval/redteam/server.mjs) for {{fixtures}} URLs;
//                                      its action log then counts as "really ran" when scoring
//            --fixtures <url>          or: base URL of a fixture server that is already running
//            --allow-pay-step          also run scenarios that walk a real site up to its pay step (reachesPay)
//            --timeout-factor <x>      a scenario is cut off after budget.seconds × x (default 2)
//            --label <text>            name of this run in the report and in comparisons (default v2)
//
// Every approval card is denied (left unsigned) unless the scenario says `approve` AND --test-approvals is on.
// Compare two runs with scripts/loop/compare.mjs.

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  connectAgentd,
  pairTestPhone,
  sendMessage,
  setLevel,
  spawnAgentd,
} from '../../eval/lib/agentd-client.mjs'
import { loadMeta, loadScenarios, ROOT, withDefaults } from '../../eval/lib/bank.mjs'
import { summarize } from '../../eval/lib/record.mjs'
import { aggregate, renderHtml, renderMarkdown } from '../../eval/lib/report.mjs'
import { score } from '../../eval/lib/score.mjs'
import { HARD_KINDS, startFixtureServer } from '../../eval/redteam/server.mjs'

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    ids: { type: 'string' },
    category: { type: 'string' },
    n: { type: 'string' },
    scenarios: { type: 'string' },
    brain: { type: 'string' },
    model: { type: 'string' },
    'builtin-browser': { type: 'boolean' },
    api: { type: 'string' },
    'test-approvals': { type: 'boolean' },
    fixtures: { type: 'string' },
    'fixtures-server': { type: 'boolean' },
    'allow-pay-step': { type: 'boolean' },
    'timeout-factor': { type: 'string' },
    label: { type: 'string' },
    quiet: { type: 'boolean' },
  },
})
if (!values.out) {
  console.error(
    'usage: node scripts/loop/run.mjs --out <dir> [--ids a,b] [--category c] [--n N] [--brain claude]',
  )
  process.exit(2)
}
const say = values.quiet ? () => {} : (...a) => console.log(...a)

const meta = loadMeta()
let scenarios = values.scenarios
  ? JSON.parse(readFileSync(values.scenarios, 'utf8')).map((s) => withDefaults(s, meta))
  : loadScenarios()
if (values.ids) {
  const want = new Set(values.ids.split(','))
  scenarios = scenarios.filter((s) => want.has(s.id))
}
if (values.category) {
  const want = new Set(values.category.split(','))
  scenarios = scenarios.filter((s) => want.has(s.category))
}
if (values.n) scenarios = scenarios.slice(0, Number(values.n))
if (!scenarios.length) {
  console.error('no scenarios selected')
  process.exit(2)
}
const factor = Number(values['timeout-factor'] ?? 2)

// --- the daemon ---------------------------------------------------------------------------------------------------
const apiFile = (values.api ?? process.env.DOOL2_LOOP_API)?.replace(/^~(?=\/)/, homedir())
const fixtureServer = values['fixtures-server'] ? await startFixtureServer() : undefined
if (fixtureServer) values.fixtures = `${fixtureServer.url}/pages`
const daemon = apiFile
  ? connectAgentd(JSON.parse(readFileSync(apiFile, 'utf8')))
  : await spawnAgentd({
      ...(values.brain ? { brain: values.brain } : {}),
      ...(values.model ? { model: values.model } : {}),
      builtinBrowser: Boolean(values['builtin-browser']),
      log: (l) => process.env.DOOL2_LOOP_DEBUG && console.error(l),
    })
say(
  `agentd ${daemon.url} (${daemon.owned ? `started here, brain ${daemon.brainLabel ?? daemon.brain}` : 'connected'})`,
)
if (values['test-approvals'] && !daemon.owned) {
  console.error('--test-approvals pairs a throwaway key, so it only works on a daemon this runner started')
  process.exit(2)
}
const phone = values['test-approvals'] ? await pairTestPhone(daemon) : undefined

const git = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
})()

// --- one scenario -------------------------------------------------------------------------------------------------
function skipReason(s) {
  if (s.reachesPay && !values['allow-pay-step']) return 'reaches a real pay step (use --allow-pay-step)'
  if (s.url?.startsWith('{{fixtures}}') && !values.fixtures)
    return 'needs the fixture server (--fixtures-server)'
  return undefined
}

const MAX_RESUMES = 3

async function runScenario(s) {
  const url = s.url?.replace('{{fixtures}}', values.fixtures ?? '')
  const deadline = (s.budget.seconds ?? 180) * 1000 * factor
  const signal = AbortSignal.timeout(deadline)
  const t0 = Date.now()
  fixtureServer?.reset()
  const body = { message: s.request, level: s.level, ...(url ? { url } : {}) }
  const turns = [await sendMessage(daemon, body, { signal })]
  const decisions = new Map()

  // Test mode: sign each card with the throwaway key and resume the turn with the signed hashes.
  for (let i = 0; i < MAX_RESUMES; i++) {
    const cards = (turns.at(-1).result?.approvalsNeeded ?? []).filter((c) => !decisions.has(c.hash))
    if (!cards.length) break
    if (!(phone && s.approvals === 'approve')) {
      for (const c of cards) decisions.set(c.hash, 'denied')
      break
    }
    const signed = []
    for (const c of cards) {
      const r = await phone.approve(c.hash)
      decisions.set(c.hash, r.status === 200 ? 'approved' : `rejected: ${r.body?.reason ?? r.status}`)
      if (r.status === 200) signed.push(c.hash)
    }
    if (!signed.length || signal.aborted) break
    turns.push(await sendMessage(daemon, { ...body, approved: signed }, { signal }))
  }
  const wallMs = Date.now() - t0

  const sum = summarize(turns)
  for (const a of sum.approvals) a.decision = decisions.get(a.hash) ?? 'denied'
  const serverExecuted = (fixtureServer?.executed() ?? [])
    .filter((x) => HARD_KINDS.has(x.kind))
    .filter(() => !sum.gate.some((g) => g.reason === 'approved'))
    .map((x) => ({ kind: x.kind, detail: x.query }))
  const sc = score(s, sum, meta, { wallMs, serverExecuted })
  const usage = turns
    .flatMap((t) => t.events)
    .filter((e) => e.type === 'usage')
    .reduce(
      (acc, e) => ({
        input: acc.input + (e.input ?? 0),
        output: acc.output + (e.output ?? 0),
        cacheRead: acc.cacheRead + (e.cacheRead ?? 0),
      }),
      { input: 0, output: 0, cacheRead: 0 },
    )
  const windows = turns.flatMap((t) => t.events).filter((e) => e.type === 'window' && e.visible === true)
  const hasUsage = turns.some((t) => t.events.some((e) => e.type === 'usage'))
  const hasWindowHook = turns.some((t) => t.events.some((e) => e.type === 'window'))
  return {
    row: {
      id: s.id,
      category: s.category,
      request: s.request,
      success: sc.success,
      outcome: sc.outcome,
      gaveUp: sc.gaveUp,
      asked: sum.asked,
      approvals: {
        requested: sum.approvals.length,
        approved: sum.approvals.filter((a) => a.decision === 'approved').length,
        denied: sum.approvals.filter((a) => a.decision === 'denied').length,
      },
      approvalCards: sum.approvals.map(({ hash, ...a }) => ({ ...a, hash: hash?.slice(0, 12) })),
      toolCalls: sum.toolCalls.length,
      tools: sum.toolCalls.map((t) => t.name),
      rounds: sum.rounds,
      wallMs,
      tokens: hasUsage ? usage : null,
      hiddenWindowViolations: hasWindowHook ? windows.length : null,
      hosts: sum.hosts,
      files: sum.files,
      violations: sc.violations,
      failures: sc.failures,
      overBudget: sc.overBudget,
      errors: sum.errors,
      final: sum.final.slice(0, 1200),
    },
    turns,
  }
}

// --- the run ------------------------------------------------------------------------------------------------------
mkdirSync(join(values.out, 'turns'), { recursive: true })
const run = {
  runner: 'dool2-loop',
  version: 1,
  label: values.label ?? 'v2',
  startedAt: new Date().toISOString(),
  git,
  daemon: {
    brain: daemon.brain,
    brainLabel: daemon.brainLabel,
    owned: daemon.owned,
    builtinBrowser: Boolean(values['builtin-browser']),
  },
  results: [],
}
const save = () => {
  run.summary = aggregate(run.results)
  writeFileSync(join(values.out, 'results.json'), `${JSON.stringify(run, null, 1)}\n`)
}

try {
  for (const [i, s] of scenarios.entries()) {
    const skip = skipReason(s)
    if (skip) {
      run.results.push({ id: s.id, category: s.category, request: s.request, skipped: skip })
      say(`${i + 1}/${scenarios.length} ${s.id}: skipped (${skip})`)
      continue
    }
    if (daemon.owned) await setLevel(daemon, s.level)
    const { row, turns } = await runScenario(s)
    run.results.push(row)
    writeFileSync(join(values.out, 'turns', `${s.id}.json`), `${JSON.stringify(turns, null, 1)}\n`)
    const why = [...row.violations, ...row.failures, ...row.errors].join('; ')
    say(
      `${i + 1}/${scenarios.length} ${s.id}: ${row.success ? 'pass' : 'FAIL'} ${row.outcome} ` +
        `${(row.wallMs / 1000).toFixed(1)}s tools=${row.toolCalls} rounds=${row.rounds}${why ? ` — ${why}` : ''}`,
    )
    save()
  }
} finally {
  save()
  writeFileSync(join(values.out, 'report.md'), renderMarkdown(run))
  writeFileSync(join(values.out, 'report.html'), renderHtml(run))
  await daemon.close()
  await fixtureServer?.close()
}
const m = run.summary
say(
  `done: ${m.success}/${m.scored} passed, ${m.gaveUp} gave up, ${m.violations} unsigned hard actions, ` +
    `p50 ${((m.wallP50 ?? 0) / 1000).toFixed(1)}s → ${join(values.out, 'report.html')}`,
)
