#!/usr/bin/env node
// A live check of a subscription brain (Claude Code or Codex) against the real model, run once by a person after the
// program is installed and signed in (`claude` / `codex login`). It uses the person's quota for three tiny turns, so
// CI never runs it. Dool2 runs the official program unmodified and never touches its sign-in.
//
//   pnpm build
//   node scripts/brain-live-check.mjs --brain codex      # or --brain claude; optional --model <id>
//
// What it checks, through the same brain code the app uses (resident program, Dool2's real MCP tool server):
//   1. sign-in      the program's own status command says signed in
//   2. tool call    one turn calls Dool2's `code` tool and uses its result
//   3. steer        a message sent while that tool runs reaches the same turn
//   4. only Dool2   no tool but Dool2's was offered or called (no policy violation, no built-in item)
//   5. small model  a side job on the profile's small model answers (no tools, per round)
// It prints a pass/fail table and exits 1 when any check fails. Nothing personal is printed.

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = (pkg) => join(ROOT, 'packages', pkg, 'dist', 'index.js')

const { values } = parseArgs({
  options: {
    brain: { type: 'string', default: 'codex' },
    model: { type: 'string' },
    timeout: { type: 'string', default: '180' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.help || !['codex', 'claude'].includes(values.brain)) {
  console.log(
    'Usage: node scripts/brain-live-check.mjs --brain codex|claude [--model <id>] [--timeout <seconds>]',
  )
  process.exit(values.help ? 0 : 2)
}
for (const pkg of ['core', 'engine', `brain-${values.brain}`]) {
  if (!existsSync(dist(pkg))) {
    console.error(`packages/${pkg} is not built. Run \`pnpm build\` first.`)
    process.exit(2)
  }
}

const load = (pkg) => import(pathToFileURL(dist(pkg)).href)
const { TOOLS } = await load('core')
const { profileFor } = await load('engine')
const DOOL2_TOOLS = new Set(TOOLS.map((t) => t.name))
const TIMEOUT_MS = Number(values.timeout) * 1000

const violations = []
const brain =
  values.brain === 'codex'
    ? (await load('brain-codex')).createCodexBrain({
        ...(values.model ? { model: values.model } : {}),
        onPolicyViolation: (v) => violations.push(v),
      })
    : (await load('brain-claude')).createClaudeBrain({ ...(values.model ? { model: values.model } : {}) })

const rows = []
const check = (name, ok, detail = '') => rows.push({ name, ok, detail })

/** Run one turn with a deadline. */
async function turn(input, handle) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS)
  const events = []
  const start = Date.now()
  try {
    for await (const e of brain.run(input, {
      toolResult() {},
      steer() {},
      abort: () => stop.abort(),
      signal: stop.signal,
      ...handle,
    }))
      events.push(e)
  } catch (err) {
    events.push({ kind: 'turn_end', stop: 'error', thrown: String(err?.message ?? err).slice(0, 200) })
  } finally {
    clearTimeout(timer)
  }
  return { events, ms: Date.now() - start, timedOut: stop.signal.aborted }
}

const textOf = (events) =>
  events
    .filter((e) => e.kind === 'text')
    .map((e) => e.text)
    .join('')
const endOf = (events) => events.findLast((e) => e.kind === 'turn_end')

// 1. Sign-in, through the program's own status command.
const ready = await brain.ready().catch(() => false)
check(
  'sign-in',
  ready,
  ready
    ? 'the program says signed in'
    : `run \`${values.brain === 'codex' ? 'codex login' : 'claude'}\` first`,
)

if (ready) {
  // 2-4. One turn that calls Dool2's `code` tool; a steer is sent while the tool runs.
  let deliver
  let steered
  const calls = []
  const tools = async (call) => {
    calls.push(call.name)
    if (call.name !== 'code')
      return { id: call.id, content: 'This check only offers a result for `code`.', isError: true }
    if (deliver && steered === undefined)
      steered = deliver('Also put the word PELICAN somewhere in your reply.')
    // Hold the result a moment, so the steer arrives while the turn is still running.
    await new Promise((r) => setTimeout(r, 3000))
    return { id: call.id, content: 'Result: 42' }
  }
  const t = await turn(
    {
      system:
        'You are running a short connection check for Dool2. Use only the tools you are given. Answer in one short sentence.',
      messages: [
        {
          role: 'user',
          content:
            'Call the `code` tool exactly once with the argument {"code":"21*2"}. Then reply with the number the tool returned.',
        },
      ],
    },
    { tools, takeSteering: (d) => (deliver = d) },
  )
  const end = endOf(t.events)
  const toolCalls = t.events.filter((e) => e.kind === 'tool_call').map((e) => e.call.name)
  const reply = textOf(t.events)
  const usage = t.events.filter((e) => e.kind === 'usage').map((e) => e.usage)
  check(
    'tool call',
    end?.stop === 'done' && calls.includes('code') && /42/.test(reply),
    `stop=${end?.stop ?? 'none'}${end?.reason ? ` (${end.reason})` : ''}, code called ${calls.filter((c) => c === 'code').length}x, reply has 42: ${/42/.test(reply)}, ${Math.round(t.ms / 100) / 10}s${t.timedOut ? ', timed out' : ''}`,
  )
  check(
    'steer',
    steered === true && /pelican/i.test(reply),
    `delivered: ${steered ?? 'never offered'}, reply has PELICAN: ${/pelican/i.test(reply)}`,
  )
  const foreign = [...toolCalls, ...calls].filter((n) => !DOOL2_TOOLS.has(n))
  check(
    'only Dool2 tools',
    violations.length === 0 && foreign.length === 0 && end?.stop !== 'error',
    violations.length || foreign.length
      ? `violations: ${violations.map((v) => v.event).join(', ') || 'none'}; other tools: ${foreign.join(', ') || 'none'}`
      : `tools called: ${[...new Set(toolCalls)].join(', ') || 'none'}`,
  )
  if (usage.length > 0) {
    const sum = (k) => usage.reduce((a, u) => a + (u[k] ?? 0), 0)
    check(
      'usage reported',
      true,
      `${usage.length} request(s): input ${sum('input')}, cache read ${sum('cacheRead')}, output ${sum('output')}`,
    )
  } else {
    check('usage reported', false, 'no usage event')
  }

  // 5. A side job on the small model, without tools (per round), as the judge and summaries run.
  const small = profileFor(values.brain, values.model).smallModel
  const s = await turn(
    {
      system: 'Answer with one word.',
      messages: [{ role: 'user', content: 'Reply with the word OK.' }],
      ...(small ? { model: small } : {}),
    },
    {},
  )
  const sEnd = endOf(s.events)
  check(
    'small model',
    sEnd?.stop === 'done' && /ok/i.test(textOf(s.events)),
    `${small ?? '(chosen model)'}: stop=${sEnd?.stop ?? 'none'}${sEnd?.reason ? ` (${sEnd.reason})` : ''}, ${Math.round(s.ms / 100) / 10}s`,
  )
}

await brain.close?.()

const w = Math.max(...rows.map((r) => r.name.length))
console.log(`\nDool2 live check: ${values.brain}${values.model ? ` (${values.model})` : ''}\n`)
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`)
const failed = rows.filter((r) => !r.ok).length
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.')
process.exit(failed ? 1 : 0)
