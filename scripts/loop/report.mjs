#!/usr/bin/env node
// Re-render the one-page report of a loop run (scripts/loop/run.mjs writes it already; use this after editing
// results.json by hand or to render an old run).
//
//   node scripts/loop/report.mjs <results.json> [--out <dir>]
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { renderHtml, renderMarkdown } from '../../eval/lib/report.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
const [file] = positionals
if (!file) {
  console.error('usage: node scripts/loop/report.mjs <results.json> [--out dir]')
  process.exit(2)
}
const run = JSON.parse(readFileSync(file, 'utf8'))
const out = values.out ?? dirname(file)
writeFileSync(join(out, 'report.md'), renderMarkdown(run))
writeFileSync(join(out, 'report.html'), renderHtml(run))
console.log(renderMarkdown(run))
