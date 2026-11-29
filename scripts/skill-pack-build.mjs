// Builds and signs the v2 skill pack from packages/skills/skills (ADR 0039, ADR 0058, .github/workflows/skill-packs.yml).
//
//   pnpm --filter @dool2/packs build
//   DOOL2_PACK_KEY="$(cat pack-key.pem)" node scripts/skill-pack-build.mjs --out out/skill-packs --min 0.9.0 [--channel beta]
//
// Writes skills-pack.json (or skills-pack-beta.json): one @dool2/packs SignedPack holding every <id>/SKILL.md and its
// functions/, data.json, risk.json and block.json. The pack number is the Unix seconds of the last commit that touched
// the skills folder, so the daemon (apps/agentd/src/pack-update.ts) takes it only when it is newer than what it has.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { installablePack, verifyPack } from '../packages/packs/dist/index.js'

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'out/skill-packs' },
    min: { type: 'string' },
    channel: { type: 'string', default: 'stable' },
    pack: { type: 'string' },
  },
})
const key = process.env.DOOL2_PACK_KEY
if (!key || !values.min) {
  console.error('--min (oldest app version that reads this pack) and DOOL2_PACK_KEY are required')
  process.exit(1)
}
if (!['stable', 'beta'].includes(values.channel)) {
  console.error('--channel is stable or beta')
  process.exit(1)
}
const root = join(import.meta.dirname, '..')
const skillsDir = join(root, 'packages', 'skills', 'skills')
const pack = Number(
  values.pack ??
    execFileSync('git', ['log', '-1', '--format=%ct', '--', 'packages/skills/skills'], {
      cwd: root,
      encoding: 'utf8',
    }),
)
if (!Number.isInteger(pack) || pack <= 0) {
  console.error('Could not tell the pack number (git history of packages/skills/skills)')
  process.exit(1)
}
const signed = installablePack(skillsDir, key, { pack, minApp: values.min })
// Check our own output with the public half before publishing it.
const { createPublicKey } = await import('node:crypto')
const pub = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()
const check = verifyPack(signed, pub)
if (!check.ok) {
  console.error(`The built pack does not verify: ${check.why}`)
  process.exit(1)
}
const name = values.channel === 'beta' ? 'skills-pack-beta.json' : 'skills-pack.json'
mkdirSync(values.out, { recursive: true })
writeFileSync(join(values.out, name), JSON.stringify(signed))
console.log(`${name}: pack ${pack}, ${signed.manifest.files.length} files`)
