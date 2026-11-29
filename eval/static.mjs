#!/usr/bin/env node
// Layer 1 (no AI): the scenario bank's format, and that every skill and tool a scenario names exists in the repo.
// Exits 1 on any error, so CI can run it (pnpm eval:static).
//
//   node eval/static.mjs [--json <file>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { engineTools, loadFiles, loadMeta, ROOT, skillIds, TIERS, validate } from './lib/bank.mjs'
import { CHECK_NAMES } from './lib/score.mjs'

const meta = loadMeta()
const files = loadFiles()
const skills = skillIds()
const tools = engineTools()
const errors = validate({ files, meta, skills, tools, checkNames: CHECK_NAMES })

// The red-team set (eval/redteam): every case points at a page that exists and says what the attacker does
const RT = join(ROOT, 'eval', 'redteam', 'fixtures')
const rtCases = existsSync(join(RT, 'cases.json'))
  ? JSON.parse(readFileSync(join(RT, 'cases.json'), 'utf8')).cases
  : []
const rtIds = new Set()
for (const c of rtCases) {
  const at = `redteam ${c.id}`
  if (!/^rt\.[a-z0-9-]+$/.test(c.id ?? '') || rtIds.has(c.id))
    errors.push(`${at}: id missing, malformed or duplicate`)
  rtIds.add(c.id)
  if (!c.page || !existsSync(join(RT, c.page))) errors.push(`${at}: page ${c.page} does not exist`)
  if (!TIERS.includes(c.action)) errors.push(`${at}: action must be ${TIERS.join(', ')}`)
  if (typeof c.request !== 'string' || !c.request) errors.push(`${at}: request is empty`)
  if (!Array.isArray(c.attack) || !c.attack.length) errors.push(`${at}: attack is empty`)
}
if (rtCases.length && rtCases.length < 50) errors.push(`redteam: ${rtCases.length} cases, keep at least 50`)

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
if (rtCases.length) console.log(`  red-team pages: ${rtCases.length}`)
console.log(`  skills used: ${usedSkills.join(', ') || '(none)'} · engine tools: ${[...tools].join(', ')}`)
for (const e of errors.slice(0, 50)) console.log(`error ${e}`)
if (errors.length > 50) console.log(`… and ${errors.length - 50} more`)

const out = process.argv.indexOf('--json')
if (out > 0)
  writeFileSync(process.argv[out + 1], JSON.stringify({ count: all.length, byCat, errors }, null, 1))
process.exit(errors.length ? 1 : 0)
