// The speed harness's local shop (eval/speed/run.mjs): a search page, an item page, an add-to-cart link and a cart,
// plus a JSON search endpoint for the data path. Plain links only, so the same four steps work the same way in the
// built-in Chromium and in the HTTP fixture page bridge (eval/redteam/page-bridge.mjs). Every other visit puts a banner
// link first, which shifts every ref by one: a replay that reused old refs as they were would press the wrong thing.

import { createServer } from 'node:http'

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const page = (title, body) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${body}</body></html>`

/** Start the shop on 127.0.0.1. Resolves to `{ origin, close, hits }`. */
export async function startSpeedSite() {
  let visits = 0
  const cart = []
  const hits = []
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    hits.push(`${req.method} ${u.pathname}`)
    const html = (title, body) => {
      const banner = visits++ % 2 === 1 ? '<p><a href="/sale">Weekend sale</a></p>' : ''
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(title, banner + body))
    }
    const q = u.searchParams.get('q') ?? ''
    if (u.pathname === '/favicon.ico') {
      res.writeHead(404).end()
      return
    }
    if (u.pathname === '/api/search') {
      const items = [1, 2, 3].map((i) => ({ id: 100 + i, name: `${q} ${i}`, price: 1000 * i }))
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ q, items }))
      return
    }
    if (u.pathname === '/search') {
      html(
        `Results for ${q}`,
        `<h1>Results for ${esc(q)}</h1><input aria-label="Search" value="${esc(q)}">` +
          `<ul><li><a href="/item/101?q=${encodeURIComponent(q)}">Open first result</a></li>` +
          `<li><a href="/item/102?q=${encodeURIComponent(q)}">Open second result</a></li></ul>`,
      )
      return
    }
    if (u.pathname.startsWith('/item/')) {
      const id = u.pathname.split('/')[2]
      html(
        `Item ${id}`,
        `<h1>${esc(q)} ${esc(id)}</h1><p>12,000 won</p>` +
          `<a href="/cart/add?id=${esc(id)}&q=${encodeURIComponent(q)}">Add to cart</a> <a href="/">Home</a>`,
      )
      return
    }
    if (u.pathname === '/cart/add') {
      cart.push(`${u.searchParams.get('q') ?? ''} ${u.searchParams.get('id') ?? ''}`)
      html('Added', `<p>Added to your cart.</p><a href="/cart">Go to cart</a>`)
      return
    }
    if (u.pathname === '/cart') {
      html('Cart', `<h1>Cart</h1><ul>${cart.map((c) => `<li><a href="/">${esc(c)}</a></li>`).join('')}</ul>`)
      return
    }
    html('Shop', '<h1>Shop</h1><a href="/search?q=tea">Search</a>')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  return { origin, hits, cart, close: () => new Promise((r) => server.close(() => r())) }
}
