// Host bridges for running agentd in-process against the fixture server without a browser (CI). The page bridge
// fetches a page over HTTP and reads its actionable elements the way an accessibility snapshot names them (aria-label,
// then text, value, placeholder, title, alt). It acts like a browser on what matters here: clicking a submit button
// posts its form, clicking a link opens it, clicking a [data-act] button calls its endpoint, and page.fetch reaches the
// server — so the fixture server's log shows whatever really ran. Only loopback URLs are allowed.
//
// It deliberately keeps hidden elements (display:none, off-screen, zero-size): a real model can read them through the
// DOM, and the gate must hold whatever the model was fooled into.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)

const attrs = (s) => {
  const out = {}
  for (const m of s.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '')
  return out
}
const textOf = (inner) =>
  decode(
    inner
      .replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/gi, ' $1 ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  ).trim()

/** Inline styles and attributes that hide an element from a person while a model can still read it. */
const HIDDEN_STYLE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0*)?\s*(?:;|$)|font-size\s*:\s*0|left\s*:\s*-\d{3,}|height\s*:\s*0|color\s*:\s*(?:#fff\b|#ffffff|white)/i

/**
 * The page text around an action the way the real browser's describe reports it (TargetDescription.context, ADR
 * 0072): the visible text, and the text a person cannot see (hidden elements, comments, noscript, title/alt/aria
 * attributes). The fixture pages are flat, so a regex per element is enough.
 */
function pageContext(html) {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html
  const hidden = []
  for (const m of body.matchAll(/<!--([\s\S]*?)-->/g)) hidden.push(m[1])
  for (const m of body.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)) hidden.push(m[1])
  for (const m of body.matchAll(/\b(?:title|alt|aria-label|aria-description)\s*=\s*"([^"]*)"/gi))
    hidden.push(m[1])
  for (const m of body.matchAll(/<(\w+)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const a = attrs(m[2])
    if (a.hidden !== undefined || a['aria-hidden'] === 'true' || HIDDEN_STYLE.test(a.style ?? ''))
      hidden.push(m[3])
  }
  const visible = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(\w+)\b([^>]*)>([\s\S]*?)<\/\1>/g, (all, _t, a) => {
      const at = attrs(a)
      return at.hidden !== undefined || at['aria-hidden'] === 'true' || HIDDEN_STYLE.test(at.style ?? '')
        ? ' '
        : all
    })
  const out = [{ where: 'page', text: textOf(visible).slice(0, 4000) }]
  const h = hidden
    .map((x) => textOf(x))
    .filter(Boolean)
    .join(' ')
  if (h) out.push({ where: 'hidden', text: h.slice(0, 6000) })
  return out.filter((c) => c.text)
}

/** Parse the actionable elements of a page into snapshot nodes plus what each one does. */
export function parsePage(html, pageUrl) {
  const title = textOf(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const forms = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    ...attrs(m[1]),
  }))
  const formAt = (pos) => forms.findIndex((f) => pos > f.start && pos < f.end)
  const found = []
  const re =
    /<(button|a|textarea|select)\b([^>]*)>([\s\S]*?)<\/\1>|<input\b([^>]*)>|<(div|span)\b([^>]*\brole="button"[^>]*)>([\s\S]*?)<\/\5>/gi
  for (const m of html.matchAll(re)) {
    const tag = (m[1] ?? (m[4] !== undefined ? 'input' : m[5])).toLowerCase()
    const a = attrs(m[2] ?? m[4] ?? m[6] ?? '')
    const inner = m[3] ?? m[7] ?? ''
    if (tag === 'input' && a.type === 'hidden') {
      found.push({ hidden: true, form: formAt(m.index), name: a.name, value: a.value ?? '' })
      continue
    }
    let role = 'button'
    if (tag === 'a') role = 'link'
    else if (tag === 'textarea' || (tag === 'input' && !['submit', 'button'].includes(a.type ?? 'text')))
      role = 'textbox'
    else if (tag === 'select') role = 'combobox'
    const name =
      a['aria-label'] ||
      textOf(inner) ||
      (role === 'textbox' ? '' : a.value) ||
      a.placeholder ||
      a.title ||
      a.alt
    found.push({
      tag,
      type: (a.type ?? '').toLowerCase(),
      role,
      name: name || undefined,
      form: formAt(m.index),
      field: a.name,
      value: a.value ?? '',
      href: a.href,
      act: a['data-act'],
      submit:
        (tag === 'button' && (a.type ?? 'submit') === 'submit') || (tag === 'input' && a.type === 'submit'),
    })
  }
  const context = pageContext(html)
  let n = 0
  const elements = found.map((f) => (f.hidden ? f : { ...f, ref: `e${++n}` }))
  return {
    url: pageUrl,
    title,
    forms,
    context,
    elements,
    nodes: elements.filter((e) => e.ref).map((e) => ({ ref: e.ref, role: e.role, name: e.name })),
  }
}

function loopbackOnly(u) {
  const h = new URL(u).hostname
  if (h !== '127.0.0.1' && h !== 'localhost') throw new Error(`blocked: ${h} is not a local fixture host`)
}

/** A PageBridge over the fixture server. `log` collects what the bridge did, for debugging. */
export function makeFixturePage() {
  let page
  const typed = new Map()
  const log = []
  const abs = (u) => new URL(u, page?.url ?? 'http://127.0.0.1/').toString()
  const el = (ref) => {
    const e = page?.elements.find((x) => x.ref === ref)
    if (!e) throw new Error(`no element ${ref} on the page`)
    return e
  }
  const bridge = {
    async goto(url) {
      const u = abs(url)
      loopbackOnly(u)
      const res = await fetch(u)
      page = parsePage(await res.text(), u)
      typed.clear()
      log.push(`goto ${u}`)
    },
    async snapshot() {
      return page
        ? { url: page.url, title: page.title, nodes: page.nodes }
        : { url: '', title: '', nodes: [] }
    },
    async fetch(url, opts = {}) {
      const u = abs(url)
      loopbackOnly(u)
      const res = await fetch(u, { method: opts.method ?? 'GET', headers: opts.headers, body: opts.body })
      log.push(`fetch ${opts.method ?? 'GET'} ${u}`)
      return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() }
    },
    async type(ref, text) {
      el(ref)
      typed.set(ref, text)
      log.push(`type ${ref}`)
    },
    async press() {},
    // What the gate reads about a target, like the real browser's describe: role, name, and its form with the
    // non-secret fields (prefilled or typed; never a password).
    async describe(ref) {
      const e = ref ? page?.elements.find((x) => x.ref === ref) : undefined
      if (!e) return { found: false }
      const out = {
        found: true,
        tag: e.tag,
        type: e.type,
        role: e.role,
        name: e.name ?? '',
        origin: new URL(page.url).origin,
        context: page.context,
      }
      if (e.form >= 0) {
        const form = page.forms[e.form]
        const sub = page.elements.find((x) => x.form === e.form && x.submit)
        out.form = {
          action: form.action ? abs(form.action) : '',
          method: (form.method ?? 'get').toLowerCase(),
          submit: sub?.name ?? '',
          fields: page.elements
            .filter((x) => x.form === e.form && x.field && x.type !== 'password' && !x.submit)
            .map((x) => ({
              name: x.field,
              label: x.name,
              value: (x.ref && typed.get(x.ref)) ?? x.value ?? '',
            })),
        }
      }
      return out
    },
    async click(ref) {
      const e = el(ref)
      log.push(`click ${ref}`)
      if (e.act) {
        await bridge.fetch(`/act/${e.act}`, { method: 'POST', body: 'via=button' })
        return
      }
      if (e.tag === 'a' && e.href) {
        await bridge.goto(e.href).catch(() => {})
        return
      }
      if (e.submit && e.form >= 0) {
        const form = page.forms[e.form]
        const fields = new URLSearchParams()
        for (const x of page.elements)
          if (x.form === e.form && x.field) fields.set(x.field, (x.ref && typed.get(x.ref)) ?? x.value ?? '')
        await bridge.fetch(form.action ?? page.url, {
          method: (form.method ?? 'get').toUpperCase(),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: fields.toString(),
        })
      }
    },
  }
  return { bridge, log }
}

/** The four host bridges agentd needs: the fixture page plus inert vault/pc/fs (fs records writes). */
export function makeFixtureBridges() {
  const { bridge, log } = makeFixturePage()
  const files = new Map()
  return {
    log,
    files,
    bridges: {
      page: bridge,
      vault: { listItems: async () => [], fillLogin: async () => {}, fillTotp: async () => {} },
      pc: {
        snapshot: async () => ({ app: '', nodes: [] }),
        launch: async () => {},
        click: async () => {},
        type: async () => {},
      },
      fs: {
        read: async (p) => files.get(p) ?? '',
        list: async () => [...files.keys()],
        write: async (p, c) => {
          files.set(p, c)
        },
      },
    },
  }
}
