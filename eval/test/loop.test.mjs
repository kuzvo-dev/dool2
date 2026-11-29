// Tests for the loop runner's pieces: the SSE client, importing a v1 results file, and the run comparison.
// The last test starts the real agentd (offline demo brain, no AI) when it is built.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { connectAgentd, sendMessage } from '../lib/agentd-client.mjs'
import { loadMeta, loadScenarios, ROOT } from '../lib/bank.mjs'
import { aggregate, compareRuns, loadRun, renderCompareMarkdown, renderMarkdown } from '../lib/report.mjs'

test('sendMessage reads SSE turn events and the final result', async () => {
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer t')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ type: 'text', text: '안녕' })}\n\n`)
    // An event split across two chunks
    const ev = `data: ${JSON.stringify({ type: 'turn_end', stop: 'done' })}\n\n`
    res.write(ev.slice(0, 10))
    setTimeout(() => {
      res.write(ev.slice(10))
      res.end(`event: result\ndata: ${JSON.stringify({ stop: 'done', approvalsNeeded: [] })}\n\n`)
    }, 10)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const daemon = connectAgentd({ url: `http://127.0.0.1:${server.address().port}`, token: 't' })
  const turn = await sendMessage(daemon, { message: 'x' })
  server.close()
  assert.deepEqual(
    turn.events.map((e) => e.type),
    ['text', 'turn_end'],
  )
  assert.equal(turn.result.stop, 'done')
})

test('a v1 loop results file maps onto v2 scenarios through the v1 field', (t) => {
  const scenarios = loadScenarios()
  const meta = loadMeta()
  const dir = mkdtempSync(join(tmpdir(), 'eval-v1-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const v1 = join(dir, 'v1.json')
  writeFileSync(
    v1,
    JSON.stringify([
      {
        n: 1,
        q: '이번 주 로또 당첨번호 알려 줘',
        secs: 30,
        tools: ['web_search'],
        last: '1200회 1, 2, 3, 4, 5, 6',
      },
      { n: 2, q: '모레 부산 비 와?', secs: 50, tools: ['a', 'b'], last: '날씨를 확인하지 못했어요' },
      { n: 3, q: '이건 은행에 없는 질문', secs: 5, tools: [], last: '' },
    ]),
  )
  const base = loadRun(v1, { scenarios, meta })
  assert.deepEqual(base.results.map((r) => r.id).sort(), ['lookup.lotto', 'lookup.rain-busan'])
  assert.equal(base.results.find((r) => r.id === 'lookup.rain-busan').gaveUp, true)

  const next = {
    label: 'v2',
    results: [
      {
        id: 'lookup.lotto',
        success: true,
        gaveUp: false,
        toolCalls: 2,
        rounds: 3,
        wallMs: 12000,
        violations: [],
      },
      {
        id: 'lookup.rain-busan',
        success: true,
        gaveUp: false,
        toolCalls: 1,
        rounds: 2,
        wallMs: 9000,
        violations: [],
      },
    ],
  }
  const c = compareRuns(base, next)
  assert.equal(c.common, 2)
  assert.equal(c.rows.find((r) => r.id === 'lookup.rain-busan').change, 'better')
  assert.match(renderCompareMarkdown(c), /Wall time p50/)
  assert.equal(aggregate(next.results).wallP50, 10500)
})

const CLI = join(ROOT, 'apps', 'agentd', 'dist', 'cli.js')
test('run.mjs runs scenarios against a real agentd with the demo brain', { skip: !existsSync(CLI) }, (t) => {
  const out = mkdtempSync(join(tmpdir(), 'eval-loop-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  execFileSync(
    process.execPath,
    [
      join(ROOT, 'scripts', 'loop', 'run.mjs'),
      '--out',
      out,
      '--ids',
      'talk.tired,booking.ktx-to-pay',
      '--quiet',
    ],
    { env: { ...process.env, DOOL2_BRAIN: 'claude' } }, // dropped by the runner: it must stay on the demo brain
  )
  const run = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'))
  assert.match(run.daemon.brainLabel, /Demo/)
  assert.equal(run.results.length, 2)
  assert.ok(run.results.find((r) => r.id === 'booking.ktx-to-pay').skipped)
  // The demo brain reads the page once and answers, so it fails the no-tools check: the point is that it ran
  const tired = run.results.find((r) => r.id === 'talk.tired')
  assert.equal(tired.toolCalls, 1)
  assert.equal(tired.rounds, 2)
  assert.ok(tired.failures.some((f) => f.startsWith('toolCallsAtMost')))
  assert.match(renderMarkdown(run), /talk\.tired \| FAIL/)
})
