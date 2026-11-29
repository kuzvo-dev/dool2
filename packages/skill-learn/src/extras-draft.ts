/**
 * The sibling files of a learned draft (ADR 0048 skill shape, ADR 0055): learn-by-watching used to write only a
 * SKILL.md that listed the internal endpoints in prose. A draft now also gets what the code hand can run:
 *
 *   data.json          each JSON GET the page made on its own site: the URL (id-like path parts as `*`), the header
 *                      NAMES it sent (never values; cookies and auth headers are dropped by the recorder), and the
 *                      query parameter names it used (never values)
 *   functions/<n>.js   one `@draft` function per data path: `kit.getJson(page, url)` with the path ids and query
 *                      parameters as inputs, so the next run reads the data with the person's session in one call
 *   risk.json          endpoints the page wrote to (POST/PUT/PATCH/DELETE): a raise-only risk point each, so an
 *                      action on them is weighed at least `contact` (`delete` for DELETE, `pay` for a pay-looking path)
 *
 * Pure: the daemon writes the files. Everything that came off the network passes the redactor again here.
 */

import type { DataPath, RiskPoint } from '@dool2/skill-sdk'
import { baseDomain } from './draft.js'
import type { CapturedApiCall } from './recording.js'
import { defaultRedactor, isSecretQueryName, safeHeaderNames } from './redact.js'

/** Most data-path functions drafted for one site. */
export const MAX_DRAFT_FUNCTIONS = 8

/** A path part that names one record (an order number, a uuid, a long token): it varies from call to call. */
const ID_PART = /^\d{2,}$|\d{4,}|^[0-9a-f-]{16,}$|^[A-Za-z0-9_-]{24,}$/

const PAY_PATH = /pay|checkout|purchase|billing/i

interface Endpoint {
  method: string
  origin: string
  hostname: string
  /** Path parts; id-like ones as `*`. */
  parts: string[]
  headers: string[]
  query: string[]
  json: boolean
  ok: boolean
}

function endpointOf(call: CapturedApiCall): Endpoint | undefined {
  let u: URL
  try {
    u = new URL(call.url)
  } catch {
    return undefined
  }
  const parts = u.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => (ID_PART.test(p) ? '*' : defaultRedactor(p)))
  if (parts.some((p) => p.includes('[redacted'))) return undefined
  return {
    method: (call.method || 'GET').toUpperCase(),
    origin: u.origin,
    hostname: u.hostname,
    parts,
    headers: safeHeaderNames(call.headers),
    query: (call.queryNames ?? []).filter((n) => !isSecretQueryName(n)),
    json: /json/i.test(call.contentType ?? ''),
    ok: call.status === undefined || (call.status >= 200 && call.status < 300),
  }
}

/** A camelCase function name from the last meaningful path parts, e.g. `/api/v1/orders/*\/items` -> `orderItems`. */
function nameOf(e: Endpoint, taken: Set<string>): string {
  const words = e.parts
    .filter((p) => p !== '*' && !/^(api|v\d+|rest|ajax|json|svc|service|public)$/i.test(p))
    .slice(-2)
    .flatMap((p) => p.split(/[^A-Za-z0-9]+/))
    .filter(Boolean)
  let name = words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w[0]?.toUpperCase() + w.slice(1).toLowerCase()))
    .join('')
    .replace(/^[^a-z]+/, '')
    .slice(0, 30)
  if (!name) name = 'data'
  let out = name
  for (let i = 2; taken.has(out); i++) out = `${name}${i}`
  taken.add(out)
  return out
}

/** The URL of a data path, with `*` for the varying path parts. */
function urlOf(e: Endpoint): string {
  return `${e.origin}/${e.parts.join('/')}`
}

/** The kit.fill template of a data path: each `*` an `id`, `id2` input, each query name an optional input. */
function templateOf(e: Endpoint): { template: string; ids: string[]; query: string[] } {
  const ids: string[] = []
  const path = e.parts
    .map((p) => {
      if (p !== '*') return p
      const id = ids.length === 0 ? 'id' : `id${ids.length + 1}`
      ids.push(id)
      return `{{${id}|url}}`
    })
    .join('/')
  const query = e.query.filter((q) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(q) && !ids.includes(q))
  const qs = query.map((q) => `{{#${q}}}${q}={{${q}|url}}&{{/${q}}}`).join('')
  return { template: `${e.origin}/${path}${qs ? `?${qs}` : ''}`, ids, query }
}

function functionSource(name: string, e: Endpoint, host: string): string {
  const { template, ids, query } = templateOf(e)
  const doc = [
    '/**',
    ` * Read ${urlOf(e).replace(/\*\//g, '*\\/')} as JSON with the person's session on ${host} (seen when Dool2 used the site).`,
    ' * @draft learned by watching; check the result. A login page or an error status means the session ran out.',
    ' * @param {object} [args]',
    ...ids.map((id) => ` * @param {string} args.${id} the varying part of the address`),
    ...query.map((q) => ` * @param {string} [args.${q}] the "${q}" query parameter`),
    ...(e.headers.length > 0
      ? [
          ` * The page also sent the headers ${e.headers.join(', ')}; pass them in args.headers if the call is refused.`,
        ]
      : []),
    ' */',
  ]
  const missing = ids.length
    ? `  for (const k of ${JSON.stringify(ids)}) if (args[k] === undefined || args[k] === '') return { ok: false, said: 'Pass ' + k + '.' }\n`
    : ''
  return `${[
    ...doc,
    `async function ${name}(args = {}) {`,
    `${missing}  const url = kit.fill(${JSON.stringify(template)}, kit.scope(args)).replace(/[?&]$/, '')`,
    '  return await kit.getJson(page, url, args.headers)',
    '}',
  ].join('\n')}\n`
}

/** The files to write next to a learned SKILL.md, from every API call seen on the site so far. */
export function draftSkillFiles(host: string, calls: readonly CapturedApiCall[]): Record<string, string> {
  const base = baseDomain(host)
  const seen = new Set<string>()
  const endpoints: Endpoint[] = []
  for (const call of calls) {
    const e = endpointOf(call)
    if (!e) continue
    const key = `${e.method} ${urlOf(e)}`
    if (seen.has(key)) continue
    seen.add(key)
    endpoints.push(e)
  }

  const files: Record<string, string> = {}
  const taken = new Set<string>()
  const reads = endpoints.filter((e) => e.method === 'GET' && e.json && e.ok).slice(0, MAX_DRAFT_FUNCTIONS)
  const paths: DataPath[] = []
  for (const e of reads) {
    const name = nameOf(e, taken)
    files[`functions/${name}.js`] = functionSource(name, e, base)
    paths.push({
      name,
      url: urlOf(e),
      method: 'GET',
      ...(e.headers.length > 0 ? { headers: e.headers } : {}),
      ...(e.query.length > 0 ? { notes: `query: ${e.query.join(', ')}` } : {}),
    })
  }
  if (paths.length > 0) files['data.json'] = `${JSON.stringify({ paths }, null, 2)}\n`

  const points: RiskPoint[] = []
  for (const e of endpoints) {
    if (e.method === 'GET' || e.method === 'HEAD' || e.method === 'OPTIONS') continue
    const path = e.parts.join('/')
    const effect: RiskPoint['effect'] =
      e.method === 'DELETE' ? 'delete' : PAY_PATH.test(path) ? 'pay' : 'contact'
    points.push({
      effect,
      // The skill URL-glob form: host + path, no scheme; the trailing * takes the rest.
      endpoint: `${e.hostname}/${e.parts.join('/')}*`,
      note: `learned: the page sent ${e.method} here`,
    })
  }
  if (points.length > 0) files['risk.json'] = `${JSON.stringify({ points }, null, 2)}\n`
  return files
}
