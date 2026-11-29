/**
 * The skill-functions prelude: the JS source that exposes the functions of the skills resolved for a turn inside
 * the code hand's sandbox, as `skills.<id>.<name>(args)`.
 *
 * How it is wired (pure source generation, no sandbox import here): the engine runs this prelude in the turn's
 * sandbox before the brain's first `code` call. Each function body is evaluated inside a closure whose only bridges
 * are `page` (the very same gated page bridge the brain's own code uses) and `kit` (pure helpers, no host access).
 * `vault`, `pc` and `fs` are shadowed to `undefined` by name, so a skill function is written against the page only.
 * That shadowing is a convention, not the security boundary: the boundary is the gate. Whatever a function calls, it
 * calls the same read-only, gated bridges the brain's own code gets, so every acting call is weighed the same way.
 *
 * Only RESOLVED skills are injected: a skill that did not match the turn's tab URL or message contributes no code.
 */

import type { SkillFunction } from './extras.js'

/** What the prelude needs from one resolved skill. */
export interface PreludeSkill {
  id: string
  functions?: readonly SkillFunction[]
}

/**
 * Build the prelude source for the resolved skills, or `undefined` when none of them has functions. The result is a
 * single script that defines a frozen `globalThis.skills` (and the shared `kit`) and evaluates to `undefined`.
 */
export function buildSkillsPrelude(skills: readonly PreludeSkill[]): string | undefined {
  const withFns = skills.filter((s) => (s.functions?.length ?? 0) > 0)
  if (withFns.length === 0) return undefined
  const entries = withFns.map((s) => {
    const fns = (s.functions ?? []).map(
      (f) =>
        `    ${JSON.stringify(f.name)}: ((page, kit, vault, pc, fs) => {\n${f.source}\nreturn ${f.name}\n})(globalThis.page, kit),`,
    )
    return `  ${JSON.stringify(s.id)}: Object.freeze({\n${fns.join('\n')}\n  }),`
  })
  return `(() => {
const kit = (${KIT_SOURCE})()
globalThis.kit = kit
globalThis.skills = Object.freeze({
${entries.join('\n')}
})
})()`
}

/** The call syntax the brain should use for one skill function, e.g. `skills.coupang.orders(args)`. */
export function skillCallSyntax(id: string, name: string): string {
  const key = /^[A-Za-z_$][\w$]*$/.test(id) ? `.${id}` : `[${JSON.stringify(id)}]`
  return `skills${key}.${name}(args)`
}

/**
 * The `kit`: small pure helpers skill functions share (ported from the v1 connector step runner so converted
 * functions stay short). No host access; anything that touches the page takes the `page` bridge as an argument.
 * Hangul constants are built from code points so this source stays ASCII (ADR 0029).
 */
export const KIT_SOURCE = String.raw`function () {
  const TODAY = String.fromCharCode(0xc624, 0xb298)
  const TOMORROW = String.fromCharCode(0xb0b4, 0xc77c)
  const AM = String.fromCharCode(0xc624, 0xc804)
  const PM = String.fromCharCode(0xc624, 0xd6c4)
  const DOW = [0xc77c, 0xc6d4, 0xd654, 0xc218, 0xbaa9, 0xae08, 0xd1a0].map((c) => String.fromCharCode(c))
  const kst = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10)

  function pick(scope, path) {
    const keys = String(path).split('.').filter(Boolean)
    let cur = scope
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      if (cur === null || cur === undefined) return undefined
      const where = /^([^[]*)((?:\[\w+=[^\]]*\])+)$/.exec(k)
      if (where) {
        if (where[1]) cur = cur[where[1]]
        if (!Array.isArray(cur)) return undefined
        for (const m of where[2].matchAll(/\[(\w+)=([^\]]*)\]/g)) {
          const f = m[1]
          const vs = (m[2] || '').split('|')
          cur = cur.filter((x) => x !== null && typeof x === 'object' && vs.includes(String(x[f] ?? '')))
        }
        continue
      }
      if (k === '*') {
        if (cur && typeof cur === 'object' && !Array.isArray(cur)) cur = Object.values(cur)
        if (!Array.isArray(cur)) return undefined
        const rest = keys.slice(i + 1).join('.')
        const out = cur.map((x) => (rest ? pick(x, rest) : x)).filter((x) => x !== undefined && x !== null)
        return rest.split('.').includes('*') ? out.flat() : out
      }
      if (k === 'length' && (Array.isArray(cur) || typeof cur === 'string')) cur = cur.length
      else if (Array.isArray(cur) && /^-\d+$/.test(k)) cur = cur.at(Number(k))
      else cur = cur[k]
    }
    return cur
  }

  const FILTERS = {
    url: (v) => encodeURIComponent(v),
    digits: (v) => v.replace(/\D/g, ''),
    trim: (v) => v.trim(),
    re: (v) => v.replace(/[.*+?^$\x7b}()|[\]\\]/g, '\\$&'),
    dec: (v) => (/^-?\d+$/.test(v.trim()) ? String(Number(v) - 1) : ''),
    yymmdd: (v) => v.replace(/\D/g, '').slice(2, 8),
    mmdd: (v) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(v); return m ? m[1] + '.' + m[2] : v },
    ampm: (v) => {
      const m = /^(\d{1,2}):(\d{2})/.exec(v)
      if (!m) return v
      const h = Number(m[1])
      return (h < 12 ? AM : PM) + ' ' + (h % 12 === 0 ? 12 : h % 12) + ':' + m[2]
    },
    date: (v) => (/^\d{12,13}$/.test(v.trim()) ? kst(Number(v)) : v),
    ms: (v) => { const t = Date.parse(v.slice(0, 10) + 'T00:00:00+09:00'); return Number.isNaN(t) ? '' : String(t) },
    yyyy: (v) => (/^(\d{4})-/.exec(v) || [])[1] || '',
    mm: (v) => (/^\d{4}-(\d{2})/.exec(v) || [])[1] || '',
    m: (v) => String(Number((/^\d{4}-(\d{2})/.exec(v) || [])[1] || '') || ''),
    dd: (v) => (/^\d{4}-\d{2}-(\d{2})/.exec(v) || [])[1] || '',
    d: (v) => String(Number((/^\d{4}-\d{2}-(\d{2})/.exec(v) || [])[1] || '') || ''),
    dow: (v) => { const t = Date.parse(v.slice(0, 10) + 'T00:00:00Z'); return Number.isNaN(t) ? '' : DOW[new Date(t).getUTCDay()] || '' },
    kday: (v) => {
      const now = Date.now()
      if (v.startsWith(kst(now))) return TODAY
      if (v.startsWith(kst(now + 86400000))) return TOMORROW
      const m = /^\d{4}-(\d{2})-(\d{2})/.exec(v)
      return m ? m[1] + '.' + m[2] : v
    },
    daylabel: (v) => (v.startsWith(kst(Date.now())) ? TODAY : FILTERS.dow(v)),
    dd1: (v) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(v); if (!m) return ''; return m[2] === '01' ? Number(m[1]) + '.1' : m[2] },
  }
  const EXPR = /\{\{\s*([a-zA-Z_][\w.]*)((?:\s*\|\s*[a-z0-9]+)*)\s*\}\}/g
  const SECTION = /\{\{([#^])\s*([a-zA-Z_][\w.]*)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/g
  const present = (v) => v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)

  /** Fill a v1-style template: {{name|filter}}, {{#name}}only if set{{/name}}, {{^name}}only if empty{{/name}}. */
  function fill(template, scope) {
    let t = String(template)
    for (let i = 0; i < 8; i++) {
      const next = t.replace(SECTION, (_m, kind, path, inner) => (present(pick(scope, path)) === (kind === '#') ? inner : ''))
      if (next === t) break
      t = next
    }
    return t.replace(EXPR, (_m, path, filters) => {
      const raw = pick(scope, path)
      let v = raw === undefined || raw === null ? '' : typeof raw === 'string' ? raw : String(raw)
      for (const f of filters.split('|').map((x) => x.trim()).filter(Boolean)) {
        if (f === 'json') v = JSON.stringify(raw ?? null)
        else if (FILTERS[f]) v = FILTERS[f](v)
      }
      return v
    })
  }

  /** A lone "{{name}}" gives the value itself (list, number); anything else gives filled text. */
  function value(template, scope) {
    const one = /^\{\{\s*([a-zA-Z_][\w.]*)\s*\}\}$/.exec(String(template).trim())
    return one ? pick(scope, one[1]) : fill(template, scope)
  }

  /** The run scope: the caller's args, defaults, and today's date (Korea time, YYYY-MM-DD). */
  function scope(args, defaults) {
    return Object.assign({ today: kst(Date.now()) }, defaults || {}, args || {})
  }

  /** The page as text: URL, title and every node name, one per line. */
  function text(snapshot) {
    if (!snapshot) return ''
    return [snapshot.url, snapshot.title].concat((snapshot.nodes || []).map((n) => n.name || '')).join('\n')
  }

  /** Read the page as text, polling the snapshot until the pattern shows (or the tries run out). */
  async function waitFor(page, pattern, tries) {
    const re = new RegExp(pattern)
    let snap = await page.snapshot()
    for (let i = 1; i < (tries || 8) && !re.test(text(snap)); i++) snap = await page.snapshot()
    return { snapshot: snap, text: text(snap), found: re.test(text(snap)) }
  }

  const has = (screen, pattern) => new RegExp(pattern).test(typeof screen === 'string' ? screen : screen.text)

  /** First regex group of each named pattern in the screen text. */
  function find(screen, patterns) {
    const out = {}
    const t = typeof screen === 'string' ? screen : screen.text
    for (const k of Object.keys(patterns)) {
      const m = new RegExp(patterns[k]).exec(t)
      out[k] = m ? (m[1] !== undefined ? m[1] : m[0]) : ''
    }
    return out
  }

  /** A readable stop: what happened, with flags for a login screen or a site block. */
  function stop(say, s, flags) {
    return Object.assign({ ok: false, said: fill(say, s || {}) }, flags || {})
  }

  /** GET with the user's session (runs inside the page) and parse JSON. */
  async function getJson(page, url, headers) {
    const res = await page.fetch(url, { method: 'GET', headers: headers || {} })
    if (res.status < 200 || res.status >= 300) throw new Error('GET ' + url + ' answered ' + res.status)
    return JSON.parse(res.body)
  }

  /** Read JSON embedded in a page's HTML (script#id, script[type=...], or the first JSON after a marker). */
  async function embedded(page, url, opts) {
    const target = url || (await page.snapshot()).url
    const res = await page.fetch(target, { method: 'GET' })
    const html = res.body || ''
    let json
    if (opts.after) {
      const at = html.indexOf(opts.after)
      if (at === -1) return undefined
      json = firstJson(html.slice(at + opts.after.length))
    } else {
      const id = /^script#([\w-]+)$/.exec(opts.css || '')
      const type = /^script\[type=['"]?([^'"\]]+)['"]?\]$/.exec(opts.css || '')
      let re
      if (id) re = new RegExp('<script[^>]*id=["\']' + id[1] + '["\'][^>]*>([\\s\\S]*?)</script>')
      else if (type) re = new RegExp('<script[^>]*type=["\']' + type[1].replace(/[\/+.]/g, '\\$&') + '["\'][^>]*>([\\s\\S]*?)</script>')
      else throw new Error('embedded: unsupported selector ' + opts.css)
      const m = re.exec(html)
      if (!m) return undefined
      json = m[1]
    }
    if (json === undefined) return undefined
    const data = JSON.parse(json)
    return opts.pick ? pick(data, opts.pick) : data
  }

  function firstJson(s) {
    const start = s.search(/[[{]/)
    if (start === -1) return undefined
    let depth = 0
    let inStr = false
    for (let i = start; i < s.length; i++) {
      const c = s[i]
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue }
      if (c === '"') inStr = true
      else if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') { depth--; if (depth === 0) return s.slice(start, i + 1) }
    }
    return undefined
  }

  /** Reshape rows: each field is a path inside the row, or a template with {{...}} filled from the row. */
  function mapRows(list, fields, limit) {
    if (!Array.isArray(list)) return []
    const rows = list.slice(0, limit || list.length)
    return rows.map((row) => {
      const out = {}
      for (const k of Object.keys(fields)) out[k] = /\{\{/.test(fields[k]) ? fill(fields[k], row) : pick(row, fields[k])
      return out
    })
  }

  /** Keep the rows whose field passes op/value. An empty value keeps every row. */
  function filterRows(list, where, op, v) {
    if (!Array.isArray(list)) return []
    if ((op !== 'has' && op !== 'not') && (v === undefined || v === '')) return list
    const num = (x) => Number(String(x).replace(/[^\d.-]/g, ''))
    return list.filter((row) => {
      const x = pick(row, where)
      switch (op) {
        case 'eq': return String(x) === String(v)
        case 'ne': return String(x) !== String(v)
        case 'lt': return num(x) < num(v)
        case 'lte': return num(x) <= num(v)
        case 'gt': return num(x) > num(v)
        case 'gte': return num(x) >= num(v)
        case 'contains': return String(x ?? '').includes(String(v))
        case 'has': return present(x)
        case 'not': return !present(x)
        default: return true
      }
    })
  }

  /** Click the node whose visible name matches the pattern. Goes through the gate like any click. */
  async function clickText(page, pattern) {
    const re = new RegExp(pattern)
    const snap = await page.snapshot()
    const node = (snap.nodes || []).find((n) => n.name && re.test(n.name))
    if (!node) return false
    await page.click(node.ref)
    return true
  }

  /** Type into the text field whose name matches the pattern. */
  async function typeInto(page, pattern, value) {
    const re = new RegExp(pattern)
    const snap = await page.snapshot()
    const node = (snap.nodes || []).find((n) => n.name && re.test(n.name) && /textbox|searchbox|combobox/.test(n.role))
    if (!node) return false
    await page.type(node.ref, value)
    return true
  }

  /** Whether a page address matches a recorded one: origin + path, a '*' stands for one varying part, no query. */
  function samePage(url, pattern) {
    if (!pattern) return true
    const strip = (u) => String(u || '').split(/[?#]/)[0].replace(/\/+$/, '')
    const parts = strip(pattern).split('*').map((p) => p.replace(/[.*+?^$\x7b}()|[\]\\]/g, '\\$&'))
    return new RegExp('^' + parts.join('[^/]*') + '$').test(strip(url))
  }

  /**
   * The runner behind a recipe function (ADR 0055): the steps an earlier request was done with run in order, with no
   * AI step between them. Each ref a step acts on is found again on the live page by its role and name (the same ref
   * when it still names that element), on a page like the one it was recorded on. When the page differs, the run
   * stops there and returns what changed, so the brain carries on from that point. Every action still goes through
   * the gated page bridge.
   */
  function recipe(page, id, total, args, need) {
    const started = Date.now()
    let at = 0
    const note = (x) => {
      try {
        if (typeof globalThis.__dool2_note === 'function') globalThis.__dool2_note(Object.assign({ recipe: id }, x))
      } catch (e) {}
    }
    const mismatch = (what) => Object.assign(new Error(what.said), { what })
    const lacking = (need || []).filter((n) => !args || args[n] === undefined || args[n] === null || args[n] === '')
    return {
      missing: lacking.length
        ? { ok: false, recipe: 'needs-args', missing: lacking, said: 'Pass ' + lacking.join(', ') + ' for this request.' }
        : undefined,
      async ref(r, want) {
        const snap = await page.snapshot()
        if (want.url && !samePage(snap.url, want.url))
          throw mismatch({ kind: 'page', expected: want.url, found: snap.url, said: 'expected the page ' + want.url + ' but the browser is on ' + snap.url })
        const nodes = snap.nodes || []
        const same = (n) => n.role === want.role && (n.name || '') === (want.name || '')
        const own = nodes.find((n) => n.ref === r)
        if (own && same(own)) return r
        const again = nodes.find(same)
        if (again) return again.ref
        throw mismatch({
          kind: 'element',
          expected: { role: want.role, name: want.name },
          said: 'the ' + want.role + ' "' + (want.name || '') + '" is not on ' + snap.url + ' any more',
        })
      },
      async step(i, fn, statement) {
        at = i
        if (statement) globalThis.result = undefined
        const v = await fn()
        return statement && v === undefined ? globalThis.result : v
      },
      done(value) {
        note({ event: 'hit', steps: total, ms: Date.now() - started })
        return value
      },
      async stopped(err) {
        const message = String((err && err.message) || err)
        const what = err && err.what ? err.what : { kind: /^gate /.test(message) ? 'gate' : 'error', said: message }
        let now = {}
        try {
          const s = await page.snapshot()
          now = { url: s.url, title: s.title, names: (s.nodes || []).map((n) => n.name).filter(Boolean).slice(0, 30) }
        } catch (e) {}
        note({ event: 'miss', step: at, steps: total, ms: Date.now() - started, kind: what.kind })
        const ran = at > 1 ? 'ran steps 1-' + (at - 1) + ' of ' + total + ' and ' : ''
        return {
          ok: false,
          recipe: 'stopped',
          step: at,
          of: total,
          changed: what,
          page: now,
          said: 'The recipe ' + ran + 'stopped at step ' + at + ': ' + what.said + '. Carry on from this page.',
        }
      },
    }
  }

  return Object.freeze({ pick, fill, value, scope, text, waitFor, has, find, stop, getJson, embedded, mapRows, filterRows, clickText, typeInto, samePage, recipe })
}`
