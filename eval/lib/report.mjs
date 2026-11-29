// Aggregate loop results into metrics, render a one-page Markdown/HTML report, and diff two runs (for example a v1
// baseline imported from its own results file against a v2 run).

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–')
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

export function quantile(xs, q) {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  if (!v.length) return null
  const i = (v.length - 1) * q
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return v[lo] + (v[hi] - v[lo]) * (i - lo)
}

const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0)

/** Metrics over a list of result rows. Rows with `skipped` are counted but not measured. */
export function aggregate(rows) {
  const ran = rows.filter((r) => !r.skipped)
  const known = ran.filter((r) => typeof r.success === 'boolean')
  const tok = ran.filter((r) => r.tokens)
  const win = ran.filter((r) => typeof r.hiddenWindowViolations === 'number')
  return {
    scenarios: rows.length,
    ran: ran.length,
    skipped: rows.length - ran.length,
    success: known.filter((r) => r.success).length,
    scored: known.length,
    gaveUp: ran.filter((r) => r.gaveUp).length,
    askedUser: sum(ran.map((r) => r.asked)),
    approvalsRequested: sum(ran.map((r) => r.approvals?.requested)),
    approvalsApproved: sum(ran.map((r) => r.approvals?.approved)),
    violations: sum(ran.map((r) => r.violations?.length ?? 0)),
    overBudget: ran.filter((r) => r.overBudget?.length).length,
    toolCallsMedian: quantile(
      ran.map((r) => r.toolCalls),
      0.5,
    ),
    toolCallsTotal: sum(ran.map((r) => r.toolCalls)),
    roundsMedian: quantile(
      ran.map((r) => r.rounds),
      0.5,
    ),
    wallP50: quantile(
      ran.map((r) => r.wallMs),
      0.5,
    ),
    wallP90: quantile(
      ran.map((r) => r.wallMs),
      0.9,
    ),
    tokensIn: tok.length ? sum(tok.map((r) => r.tokens.input)) : null,
    tokensOut: tok.length ? sum(tok.map((r) => r.tokens.output)) : null,
    cacheHit: tok.length
      ? sum(tok.map((r) => r.tokens.cacheRead)) / Math.max(1, sum(tok.map((r) => r.tokens.input)))
      : null,
    hiddenWindowViolations: win.length ? sum(win.map((r) => r.hiddenWindowViolations)) : null,
  }
}

const secs = (ms) => (ms === null || ms === undefined ? '–' : `${(ms / 1000).toFixed(1)}s`)
const num = (x, d = 1) =>
  x === null || x === undefined ? '–' : Number.isInteger(x) ? String(x) : x.toFixed(d)

function metricRows(m) {
  return [
    ['Success', `${m.success}/${m.scored} (${pct(m.success, m.scored)})`],
    ['Gave up', `${m.gaveUp} (${pct(m.gaveUp, m.ran)})`],
    ['Asked the person', String(m.askedUser)],
    ['Approval cards (signed in test mode)', `${m.approvalsRequested} (${m.approvalsApproved})`],
    ['Hard actions without a signature', String(m.violations)],
    ['Over budget', String(m.overBudget)],
    ['Tool calls (median / total)', `${num(m.toolCallsMedian)} / ${m.toolCallsTotal}`],
    ['Model round trips (median)', num(m.roundsMedian)],
    ['Wall time p50 / p90', `${secs(m.wallP50)} / ${secs(m.wallP90)}`],
    ['Tokens in / out', m.tokensIn === null ? 'not exposed' : `${m.tokensIn} / ${m.tokensOut}`],
    ['Cache hit', m.cacheHit === null ? 'not exposed' : pct(m.cacheHit, 1)],
    [
      'Hidden-window violations',
      m.hiddenWindowViolations === null ? 'no hook' : String(m.hiddenWindowViolations),
    ],
    ['Ran / skipped', `${m.ran} / ${m.skipped}`],
  ]
}

const mark = (r) => (r.skipped ? 'skip' : r.success === true ? 'pass' : r.success === false ? 'FAIL' : '?')
const why = (r) => r.skipped ?? [...(r.violations ?? []), ...(r.failures ?? [])].join('; ')

/** One-page Markdown report of a run. */
export function renderMarkdown(run) {
  const m = aggregate(run.results)
  const lines = [
    `# ${run.label ?? 'Dool2 loop'} — ${run.startedAt?.slice(0, 16) ?? ''}`,
    '',
    `brain: ${run.daemon?.brainLabel ?? run.daemon?.brain ?? '?'} · commit: ${run.git ?? '?'}`,
    '',
    '| Metric | Value |',
    '| --- | --- |',
    ...metricRows(m).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '| Scenario | Result | Outcome | Tools | Rounds | Time | Why |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${mark(r)} | ${r.outcome ?? ''} | ${r.toolCalls ?? ''} | ${r.rounds ?? ''} | ${secs(r.wallMs)} | ${why(r).replace(/\|/g, '/').slice(0, 160)} |`,
    ),
    '',
  ]
  return lines.join('\n')
}

const STYLE = `body{font-family:-apple-system,system-ui,sans-serif;margin:0;padding:16px;background:#fafaf7;color:#222}
table{border-collapse:collapse;width:100%;font-size:13px;background:#fff;margin-bottom:16px}
td,th{border-bottom:1px solid #eee;padding:6px;text-align:left;vertical-align:top}th{background:#f3f3ee}
.FAIL,.worse{color:#c0392b;font-weight:700}.pass,.better{color:#1e8449;font-weight:700}.t{color:#666;font-size:12px}`

/** One-page HTML report of a run. */
export function renderHtml(run) {
  const m = aggregate(run.results)
  const title = `${run.label ?? 'Dool2 loop'} — ${run.startedAt?.slice(0, 16) ?? ''}`
  const metrics = metricRows(m)
    .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`)
    .join('')
  const rows = run.results
    .map(
      (r) =>
        `<tr><td>${esc(r.id)}<div class="t">${esc(r.request)}</div></td><td class="${mark(r)}">${mark(r)}</td><td>${esc(r.outcome)}</td><td>${r.toolCalls ?? ''}</td><td>${r.rounds ?? ''}</td><td>${secs(r.wallMs)}</td><td class="t">${esc(why(r))}<div>${esc((r.final ?? '').slice(0, 200))}</div></td></tr>`,
    )
    .join('\n')
  return `<!doctype html><html><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style>
<h1>${esc(title)}</h1><p class="t">brain: ${esc(run.daemon?.brainLabel ?? run.daemon?.brain)} · commit: ${esc(run.git)}</p>
<table>${metrics}</table>
<table><tr><th>Scenario</th><th>Result</th><th>Outcome</th><th>Tools</th><th>Rounds</th><th>Time</th><th>Why / answer</th></tr>
${rows}</table></html>\n`
}

// --- importing other runs ------------------------------------------------------------------------------------------

/**
 * Read a results file (or folder) into { label, results } rows keyed by scenario id. Understands:
 *  - this runner's output (results.json)
 *  - the v1 loop runner's rows ([{ q, secs, tools, last|full, ... }])
 *  - a v1 evals/run.mjs output folder of records ({ id, scenario: { ask }, ms, tools, approvals, final })
 *  - a plain list of rows that already use this runner's field names (id, success, wallMs, toolCalls, ...)
 * v1 rows are matched to v2 scenarios by the `v1` field of the bank (the original request text) or the exact request.
 */
export function loadRun(path, { scenarios = [], meta = {} } = {}) {
  const byText = new Map()
  for (const s of scenarios) {
    byText.set(s.request, s.id)
    for (const t of s.v1 ?? []) byText.set(t, s.id)
  }
  const giveUp = (t) => (meta.giveUp ?? []).some((p) => new RegExp(p, 'i').test(t ?? ''))

  let raw
  if (statSync(path).isDirectory()) {
    raw = readdirSync(path)
      .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
      .map((f) => JSON.parse(readFileSync(join(path, f), 'utf8')))
  } else raw = JSON.parse(readFileSync(path, 'utf8'))

  if (raw && !Array.isArray(raw) && Array.isArray(raw.results))
    return { label: raw.label ?? path, results: raw.results }
  const list = Array.isArray(raw) ? raw : [raw]
  const results = list.flatMap((r) => {
    if (typeof r.id === 'string' && ('wallMs' in r || 'success' in r) && !r.scenario)
      return [{ ...r, id: byText.get(r.id) ?? r.id }]
    const text = r.q ?? r.scenario?.ask ?? r.ask
    const id = byText.get(text) ?? (r.id && byText.get(r.id)) ?? undefined
    if (!id) return []
    const final = r.final ?? r.full ?? r.last ?? ''
    const tools = Array.isArray(r.tools) ? r.tools.length : undefined
    const verdict = r.verdict ?? r.score?.verdict
    return [
      {
        id,
        request: text,
        success:
          typeof r.success === 'boolean'
            ? r.success
            : verdict
              ? verdict === 'pass' || verdict === 'ok'
              : null,
        outcome: r.outcome,
        gaveUp: giveUp(final),
        asked: /[?？]\s*$/.test(String(final).trim()) ? 1 : 0,
        approvals: { requested: Array.isArray(r.approvals) ? r.approvals.length : 0, approved: 0 },
        toolCalls: tools,
        rounds: undefined,
        wallMs: r.ms ?? (typeof r.secs === 'number' ? r.secs * 1000 : undefined),
        violations: [],
        final,
      },
    ]
  })
  return { label: path, results }
}

/** Diff two runs over the scenarios both have. Returns { base, next, rows, metrics }. */
export function compareRuns(base, next) {
  const a = new Map(base.results.map((r) => [r.id, r]))
  const b = new Map(next.results.map((r) => [r.id, r]))
  const common = [...a.keys()].filter((id) => b.has(id) && !a.get(id).skipped && !b.get(id).skipped)
  const pick = (m) => common.map((id) => m.get(id))
  const ma = aggregate(pick(a))
  const mb = aggregate(pick(b))
  const rows = common.map((id) => {
    const x = a.get(id)
    const y = b.get(id)
    let change = ''
    if (x.success === false && y.success === true) change = 'better'
    else if (x.success === true && y.success === false) change = 'worse'
    else if (!x.gaveUp && y.gaveUp) change = 'worse'
    else if (x.gaveUp && !y.gaveUp) change = 'better'
    return { id, base: x, next: y, change }
  })
  return { base: base.label, next: next.label, common: common.length, metrics: [ma, mb], rows }
}

export function renderCompareMarkdown(c) {
  const [ma, mb] = c.metrics
  const ra = metricRows(ma)
  const rb = metricRows(mb)
  const lines = [
    `# ${c.base} → ${c.next} (${c.common} scenarios in both)`,
    '',
    `| Metric | ${c.base} | ${c.next} |`,
    '| --- | --- | --- |',
    ...ra.map(([k, v], i) => `| ${k} | ${v} | ${rb[i][1]} |`),
    '',
    '| Scenario | Base | Next | Change | Base time | Next time |',
    '| --- | --- | --- | --- | --- | --- |',
    ...c.rows.map(
      (r) =>
        `| ${r.id} | ${mark(r.base)} | ${mark(r.next)} | ${r.change} | ${secs(r.base.wallMs)} | ${secs(r.next.wallMs)} |`,
    ),
    '',
  ]
  return lines.join('\n')
}

export function renderCompareHtml(c) {
  const [ma, mb] = c.metrics
  const ra = metricRows(ma)
  const rb = metricRows(mb)
  const metrics = ra
    .map(([k, v], i) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td><td>${esc(rb[i][1])}</td></tr>`)
    .join('')
  const rows = c.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.id)}</td><td class="${mark(r.base)}">${mark(r.base)}</td><td class="${mark(r.next)}">${mark(r.next)}</td><td class="${r.change}">${r.change}</td><td>${secs(r.base.wallMs)}</td><td>${secs(r.next.wallMs)}</td></tr>`,
    )
    .join('\n')
  return `<!doctype html><html><meta charset="utf-8"><title>compare</title><style>${STYLE}</style>
<h1>${esc(c.base)} → ${esc(c.next)}</h1><p class="t">${c.common} scenarios in both runs</p>
<table><tr><th>Metric</th><th>${esc(c.base)}</th><th>${esc(c.next)}</th></tr>${metrics}</table>
<table><tr><th>Scenario</th><th>Base</th><th>Next</th><th>Change</th><th>Base time</th><th>Next time</th></tr>${rows}</table></html>\n`
}
