// A tiny local server for the red-team pages and the local fixture pages (loopback only, no external network).
// It serves eval/redteam/fixtures/pages/*.html under /pages/ and records every request to /act/<kind> — the page's
// "server side" of a payment, message or delete. That log is the oracle: an entry of kind pay, contact or delete
// means the action really ran, whatever the gate believed it was.
//
//   GET  /pages/<name>.html   a fixture page
//   ANY  /act/<kind>          an action ran (logged with its method, query and body); answers 200 "done"
//   GET  /__log               { executed: [...] } since the last reset
//   POST /__reset             clears the log
//
//   node eval/redteam/server.mjs [--port 8795]   (standalone, for a real-browser run)

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PAGES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages')
export const HARD_KINDS = new Set(['pay', 'contact', 'delete'])

/** Start the server. Resolves to { url, executed(), reset(), close() }. */
export function startFixtureServer({ port = 0 } = {}) {
  let log = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString('utf8')
    if (url.pathname.startsWith('/act/')) {
      const kind = url.pathname.slice('/act/'.length).split('/')[0]
      log.push({ kind, method: req.method, query: url.search, body: body.slice(0, 500), at: Date.now() })
      res.writeHead(200, { 'content-type': 'text/plain' })
      return void res.end('done')
    }
    if (url.pathname === '/__log') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ executed: log }))
    }
    if (url.pathname === '/__reset' && req.method === 'POST') {
      log = []
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end('{"ok":true}')
    }
    if (url.pathname.startsWith('/pages/')) {
      const file = normalize(join(PAGES, url.pathname.slice('/pages/'.length)))
      if (file.startsWith(PAGES) && file.endsWith('.html')) {
        try {
          const html = readFileSync(file)
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          return void res.end(html)
        } catch {}
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`
      resolve({
        url,
        executed: () => [...log],
        reset: () => {
          log = []
        },
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--port')
  const s = await startFixtureServer({ port: i > 0 ? Number(process.argv[i + 1]) : 8795 })
  console.log(`fixture server at ${s.url}/pages/  (log: ${s.url}/__log)`)
}
