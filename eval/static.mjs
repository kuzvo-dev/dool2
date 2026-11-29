#!/usr/bin/env node
// Layer 1 (no AI): the scenario bank's format, and that every skill and tool a scenario names exists in the repo.
// Exits 1 on any error, so CI can run it (pnpm eval:static).
//
//   node eval/static.mjs [--json <file>]
import { writeFileSync } from 'node:fs'
import { engineTools, loadFiles, loadMeta, skillIds, validate } from './lib/bank.mjs'
import { CHECK_NAMES } from './lib/score.mjs'

const meta = loadMeta()
const files = loadFiles()
const skills = skillIds()
const tools = engineTools()
const errors = validate({ files, meta, skills, tools, checkNames: CHECK_NAMES })

const all = files.flatMap((f) => f.scenarios)
const byCat = {}
for (const s of all) byCat[s.category] = (byCat[s.category] ?? 0) + 1
const ported = all.filter((s) => s.v1?.length).length
const usedSkills = [...new Set(all.flatMap((s) => s.skills ?? []))].sort()

console.log(
  `scenarios ${all.length} (ported from v1 ${ported}, new ${all.length - ported}) · errors ${errors.length}`,
)
console.log(
  `  ${Object.entries(byCat)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')}`,
)
console.log(`  skills used: ${usedSkills.join(', ') || '(none)'} · engine tools: ${[...tools].join(', ')}`)
for (const e of errors.slice(0, 50)) console.log(`error ${e}`)
if (errors.length > 50) console.log(`… and ${errors.length - 50} more`)

const out = process.argv.indexOf('--json')
if (out > 0)
  writeFileSync(process.argv[out + 1], JSON.stringify({ count: all.length, byCat, errors }, null, 1))
process.exit(errors.length ? 1 : 0)
