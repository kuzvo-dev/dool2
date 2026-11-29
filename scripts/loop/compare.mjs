#!/usr/bin/env node
// Diff two loop runs over the scenarios both have: success, give-ups, questions back, approvals, unsigned hard
// actions, tool calls, model round trips, wall time p50/p90, tokens. Either side can be a v1 results file (the v1
// loop runner's rows, or a v1 evals/run.mjs output folder): v1 rows are matched to v2 scenarios by the bank's `v1`
// field (the original request text), so a v1 baseline that ran elsewhere can be imported as is.
//
//   node scripts/loop/compare.mjs <base> <next> [--out <dir>] [--base-label v1] [--next-label v2]
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadMeta, loadScenarios } from '../../eval/lib/bank.mjs'
import { compareRuns, loadRun, renderCompareHtml, renderCompareMarkdown } from '../../eval/lib/report.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, 'base-label': { type: 'string' }, 'next-label': { type: 'string' } },
})
const [basePath, nextPath] = positionals
if (!basePath || !nextPath) {
  console.error('usage: node scripts/loop/compare.mjs <base results> <next results> [--out dir]')
  process.exit(2)
}
const ctx = { scenarios: loadScenarios(), meta: loadMeta() }
const base = loadRun(basePath, ctx)
const next = loadRun(nextPath, ctx)
if (values['base-label']) base.label = values['base-label']
if (values['next-label']) next.label = values['next-label']
const c = compareRuns(base, next)
const md = renderCompareMarkdown(c)
if (values.out) {
  mkdirSync(values.out, { recursive: true })
  writeFileSync(join(values.out, 'compare.md'), md)
  writeFileSync(join(values.out, 'compare.html'), renderCompareHtml(c))
  writeFileSync(join(values.out, 'compare.json'), `${JSON.stringify(c, null, 1)}\n`)
}
console.log(md)
if (!c.common)
  console.error('no scenario is in both runs (are the v1 request texts in the bank `v1` fields?)')
