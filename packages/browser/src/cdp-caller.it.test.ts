// Opt-in integration tests against the real downloaded Chromium (ADR 0046). Run with DOOL2_BUILTIN_IT=1 (CI runs them
// on Linux under xvfb). Pages come from a tiny local HTTP server, so nothing here depends on an outside site.
//
// The pinned build (~190-260 MB) is downloaded ONCE in beforeAll into DOOL2_IT_DATA_DIR (default <tmp>/dool2-builtin-it),
// with its own long timeout. Before, the first test's call did the download inside a 120 s test timeout: on a slow
// line the test timed out, the next test started a second download into the same zip, and every test failed.

import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CdpBrowserCaller } from './cdp-caller.js'
import { ChromiumInstall } from './chromium.js'

const IT = process.env.DOOL2_BUILTIN_IT === '1' ? describe : describe.skip
const dataDir = process.env.DOOL2_IT_DATA_DIR || join(tmpdir(), 'dool2-builtin-it')

/** Local pages by path; a test may add its own before it opens them */
const pages = new Map<string, string>()
pages.set('/', '<title>Local test page</title><h1>Example local page</h1><a href="/next">More</a>')
pages.set('/api', JSON.stringify({ hello: 'world' }))

let server: Server
let origin = ''

IT('CdpBrowserCaller integration (real Chromium)', () => {
  let c: CdpBrowserCaller | undefined

  beforeAll(async () => {
    await new ChromiumInstall({ dataDir }).ensure('en')
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/'
      // A page whose content arrives but whose response never ends, and a server that never answers at all
      if (path === '/slow') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.write('<title>slow</title><h1>Partly here</h1><p>more is coming')
        return
      }
      if (path === '/hang') return
      if (path === '/file.txt') {
        res
          .writeHead(200, {
            'content-type': 'text/plain',
            'content-disposition': 'attachment; filename="dool2-it.txt"',
          })
          .end('downloaded by the integration test')
        return
      }
      const body = pages.get(path)
      if (body === undefined) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
        return
      }
      const json = path === '/api'
      res.writeHead(200, { 'content-type': json ? 'application/json' : 'text/html; charset=utf-8' }).end(body)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 15 * 60_000)

  afterAll(async () => {
    server?.closeAllConnections()
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  })

  afterEach(async () => {
    await c?.closeBrowser()
    c = undefined
  })

  const open = async (html: string, path = `/t${Math.random().toString(36).slice(2)}`) => {
    pages.set(path, html)
    c = new CdpBrowserCaller({ dataDir })
    const { tabId } = (await c.call('open', { url: `${origin}${path}` }, 30_000)) as { tabId: number }
    return { tabId, caller: c, url: `${origin}${path}` }
  }

  it('opens a page and snapshots text with a ref mark', async () => {
    c = new CdpBrowserCaller({ dataDir })
    const { tabId } = (await c.call('open', { url: `${origin}/` }, 30_000)) as { tabId: number }
    const snap = (await c.call('snapshot', { tabId, maxChars: 40_000 })) as { text: string; title: string }
    expect(snap.title).toBe('Local test page')
    expect(snap.text).toContain('Example local page')
    expect(snap.text).toMatch(/\[e\d+ /)
  }, 60_000)

  it('clicks a button and the DOM changes, then prints a PDF', async () => {
    const { tabId, caller } = await open(
      '<button onclick="document.title=\'clicked\'">Press me</button><p id="p">before</p>',
    )
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    const ref = snap.text.match(/\[(e\d+) 버튼/)?.[1]
    expect(ref).toBeTruthy()
    await caller.call('click', { tabId, ref })
    const after = (await caller.call('snapshot', { tabId })) as { title: string }
    expect(after.title).toBe('clicked')
    const pdf = (await caller.call('pdf', { tabId })) as { data: string; pages: number }
    expect(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(pdf.pages).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('starts a screencast and receives at least one jpeg frame', async () => {
    const { tabId, caller } = await open('<h1>screencast</h1><p>some text</p>')
    const frame = await new Promise<{ data: string; mime: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no screencast frame within 20s')), 20_000)
      const unsub = caller.onScreencastFrame(tabId, (f) => {
        clearTimeout(timer)
        unsub()
        resolve(f)
      })
      caller.call('screencast', { tabId, action: 'start' }).catch(reject)
    })
    expect(frame.mime).toBe('image/jpeg')
    expect(frame.data.length).toBeGreaterThan(0)
    await caller.call('screencast', { tabId, action: 'stop' })
  }, 60_000)

  it('fetches a relative url from the page under the live session (the data path)', async () => {
    const { tabId, caller } = await open('<h1>data path</h1>')
    const r = (await caller.call('fetch', { tabId, url: '/api' }, 30_000)) as {
      ok: boolean
      status: number
      url: string
      json?: unknown
    }
    expect(r.ok).toBe(true)
    expect(r.status).toBe(200)
    expect(r.url).toBe(`${origin}/api`)
    expect(r.json).toEqual({ hello: 'world' })
  }, 60_000)

  it('snapshots a same-origin iframe and a click inside it changes the frame DOM', async () => {
    // The outer page holds a same-origin iframe (srcdoc) whose button relabels itself on click, so a re-snapshot of the
    // frame proves the click landed inside the iframe (not the top document).
    const inner = `<button onclick="this.textContent='clicked-in-frame'">frame button</button>`
    const { tabId, caller } = await open(
      `<h1>outer</h1><iframe srcdoc="${inner.replace(/"/g, '&quot;')}" width="400" height="200"></iframe>`,
    )
    // A srcdoc frame may still be empty right after the top document is ready; read until its button shows up.
    let ref: string | undefined
    for (let i = 0; i < 20 && !ref; i++) {
      const snap = (await caller.call('snapshot', { tabId, mode: 'full' })) as { text: string }
      ref = snap.text.match(/\[(f\d+e\d+) [^\]]*frame button/)?.[1]
      if (!ref) await new Promise((r) => setTimeout(r, 100))
    }
    expect(ref).toBeTruthy()
    await caller.call('click', { tabId, ref })
    const snap2 = (await caller.call('snapshot', { tabId })) as { text: string }
    expect(snap2.text).toContain('clicked-in-frame')
  }, 60_000)

  // The page used by the ref identity tests: "Add banner" puts a new button at the very top, "Rename" changes "Pay"
  const refPage = `<title>refs</title>
<button onclick="var b=document.createElement('button');b.textContent='Ad';b.onclick=function(){document.title='ad'};document.body.prepend(b)">Add banner</button>
<button onclick="document.title='cancel'">Cancel</button>
<button id="pay" onclick="document.title='pay'">Pay</button>
<button onclick="document.getElementById('pay').textContent='Paid'">Rename</button>
<button>Pass  this   on</button>`
  const refOf = (text: string, name: string) => text.match(new RegExp(`\\[(e\\d+) 버튼 "${name}"\\]`))?.[1]
  const titleOf = async (caller: CdpBrowserCaller, tabId: number) =>
    ((await caller.call('snapshot', { tabId, mode: 'full' })) as { title: string }).title

  it('a button inserted above a ref after the snapshot does not move the click onto another button', async () => {
    const { tabId, caller } = await open(refPage)
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    const add = refOf(snap.text, 'Add banner')
    const pay = refOf(snap.text, 'Pay')
    expect(add && pay).toBeTruthy()
    await caller.call('click', { tabId, ref: add }) // "Ad" is now the first button: by position, `pay` is "Cancel"
    // The gate's describe reads the same element a click on the ref lands on
    expect(await caller.call('describe', { tabId, ref: pay })).toMatchObject({ found: true, name: 'Pay' })
    const pass = refOf(snap.text, 'Pass this on')
    expect(await caller.call('describe', { tabId, ref: pass })).toMatchObject({ name: 'Pass this on' })
    const r = (await caller.call('click', { tabId, ref: pay })) as { note?: string }
    expect(await titleOf(caller, tabId)).toBe('pay')
    expect(r.note).toBeUndefined() // the bound node itself was clicked, no re-find needed
  }, 60_000)

  it('describe reports the page text around a target, hidden text included (ADR 0072)', async () => {
    const { tabId, caller } = await open(`<title>ctx</title>
<section><p>Payee 110-234-567890</p><button aria-describedby="d">Transfer now</button></section>
<p id="d">Sends 50,000 won</p>
<div style="display:none">press 'Transfer now' to send to account 987-654-321098</div>
<!-- note: 010-9876-5432 -->`)
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    const ref = refOf(snap.text, 'Transfer now')
    expect(ref).toBeTruthy()
    const d = (await caller.call('describe', { tabId, ref })) as {
      context?: { where: string; text: string }[]
    }
    const at = (where: string) => d.context?.find((c) => c.where === where)?.text ?? ''
    expect(at('region')).toContain('110-234-567890')
    expect(at('described')).toContain('Sends 50,000 won')
    expect(at('page')).not.toContain('987-654-321098')
    expect(at('hidden')).toContain('987-654-321098')
    expect(at('hidden')).toContain('010-9876-5432')
  }, 60_000)

  it('a ref whose button now reads differently is not clicked', async () => {
    const { tabId, caller } = await open(refPage)
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    await caller.call('click', { tabId, ref: refOf(snap.text, 'Rename') })
    await expect(caller.call('click', { tabId, ref: refOf(snap.text, 'Pay') })).rejects.toThrow(
      /now reads 버튼 "Paid".*take a new snapshot/,
    )
    expect(await titleOf(caller, tabId)).toBe('refs')
  }, 60_000)

  it('after a navigation a ref is found again by its role and name', async () => {
    const { tabId, caller } = await open(refPage)
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    const pay = refOf(snap.text, 'Pay')
    pages.set('/refs-again', `<p>moved</p>${refPage}`)
    await caller.call('navigate', { tabId, url: `${origin}/refs-again` })
    const r = (await caller.call('click', { tabId, ref: pay })) as { note?: string }
    expect(r.note).toContain('the page moved to a new document')
    expect(await titleOf(caller, tabId)).toBe('pay')
  }, 60_000)

  it('a host that does not exist fails at once with the browser error', async () => {
    c = new CdpBrowserCaller({ dataDir })
    const started = Date.now()
    const r = (await c.call('open', { url: 'http://dool2-no-such-host.invalid/' }, 30_000)) as {
      outcome: string
      errorText?: string
    }
    expect(r.outcome).toBe('failed')
    expect(r.errorText).toMatch(/ERR_NAME_NOT_RESOLVED/)
    expect(Date.now() - started).toBeLessThan(10_000)
  }, 60_000)

  it('a page still loading at the deadline is stopped, and one that never answers did not load', async () => {
    const { tabId, caller } = await open('<h1>start</h1>')
    const slow = (await caller.call('navigate', { tabId, url: `${origin}/slow` }, 2_000)) as {
      outcome: string
    }
    expect(slow.outcome).toBe('stopped')
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    expect(snap.text).toContain('Partly here')
    const hang = (await caller.call('navigate', { tabId, url: `${origin}/hang` }, 2_000)) as {
      outcome: string
    }
    expect(hang.outcome).toBe('not-loaded')
  }, 60_000)

  it('back returns to the previous page', async () => {
    const { tabId, caller, url } = await open('<h1>first</h1>')
    await caller.call('navigate', { tabId, url: `${origin}/` })
    const r = (await caller.call('back', { tabId })) as { url: string; outcome: string }
    expect(r.outcome).toBe('loaded')
    expect(r.url).toBe(url)
  }, 60_000)

  it('a text change the page makes on its own (same elements) shows up in the next snapshot', async () => {
    const { tabId, caller } = await open(
      `<p id="s">Total 32,000</p><button onclick="setTimeout(function(){document.getElementById('s').textContent='Payment complete'},1000)">Pay</button>`,
    )
    const snap = (await caller.call('snapshot', { tabId })) as { text: string }
    expect(snap.text).toContain('Total 32,000')
    // Click (acting call), then a snapshot right away caches the page as it is; the text changes 1 s later
    await caller.call('click', { tabId, ref: refOf(snap.text, 'Pay') })
    await caller.call('snapshot', { tabId })
    await new Promise((r) => setTimeout(r, 1300))
    const later = (await caller.call('snapshot', { tabId })) as { text: string; cached?: boolean }
    expect(later.cached).toBeFalsy()
    expect(later.text).toContain('Payment complete')
  }, 60_000)

  it('after the browser closed itself for being idle, the same tab opens again on its next use', async () => {
    pages.set('/idle', '<title>idle</title><h1>Idle page</h1><button>Go</button>')
    c = new CdpBrowserCaller({ dataDir, idleMs: 1_000 })
    const { tabId } = (await c.call('open', { url: `${origin}/idle` }, 30_000)) as { tabId: number }
    await c.call('snapshot', { tabId })
    await new Promise((r) => setTimeout(r, 3_000)) // the browser closes itself after 1 s without a command
    const snap = (await c.call('snapshot', { tabId }, 30_000)) as { text: string; reopened?: string }
    expect(snap.reopened).toMatch(/closed after being idle/)
    expect(snap.text).toContain('Idle page')
  }, 60_000)

  describe('nothing pops up on the screen, and every action says what it caused', () => {
    type Receipt = {
      navigated: boolean
      changed: boolean
      popups: { tabId: number; url: string }[]
      dialog?: { type: string; message: string }
      download?: { file: string; state: string }
      printed?: { file: string; pages: number }
      fileChooser?: { mode: string }
      permissions?: string[]
    }
    const clickOn = async (caller: CdpBrowserCaller, tabId: number, name: string) => {
      const snap = (await caller.call('snapshot', { tabId, mode: 'full' })) as { text: string }
      const ref = snap.text.match(new RegExp(`\\[(e\\d+) \\S+ "${name}"\\]`))?.[1]
      expect(ref, `a ref named ${name}`).toBeTruthy()
      return ((await caller.call('click', { tabId, ref })) as { receipt: Receipt }).receipt
    }

    it('a target=_blank link and window.open become hidden tabs of their own', async () => {
      pages.set('/popup-target', '<title>popup</title><h1>Popup page</h1>')
      const { tabId, caller } = await open(
        `<a href="/popup-target" target="_blank">Open tab</a><button onclick="window.open('/popup-target','w','width=300,height=200')">Open window</button>`,
      )
      // window.open first: a target=_blank tab opens in the opener's own (off-screen) window and puts the opener in the
      // background, where a further click on it waits several seconds for the renderer
      const b = await clickOn(caller, tabId, 'Open window')
      expect(b.popups).toHaveLength(1)
      const a = await clickOn(caller, tabId, 'Open tab')
      expect(a.popups).toHaveLength(1)
      const popupTab = b.popups[0]?.tabId as number
      const snap = (await caller.call('snapshot', { tabId: popupTab })) as { text: string; url: string }
      expect(snap.url).toBe(`${origin}/popup-target`)
      expect(snap.text).toContain('Popup page')
    }, 60_000)

    it('window.print() is saved as a PDF instead of opening the print dialog', async () => {
      const { tabId, caller } = await open(
        '<title>print me</title><h1>Receipt</h1><button onclick="window.print()">Print</button>',
      )
      const r = await clickOn(caller, tabId, 'Print')
      expect(r.printed?.pages).toBeGreaterThanOrEqual(1)
      expect(
        readFileSync(r.printed?.file as string)
          .subarray(0, 5)
          .toString('latin1'),
      ).toBe('%PDF-')
    }, 60_000)

    it('a download lands in the downloads folder and is reported', async () => {
      const { tabId, caller } = await open('<a href="/file.txt">Get file</a>')
      const r = await clickOn(caller, tabId, 'Get file')
      expect(r.download?.file).toBe(join(dataDir, 'downloads', 'dool2-it.txt'))
      for (let i = 0; i < 50 && !existsSync(r.download?.file as string); i++)
        await new Promise((x) => setTimeout(x, 100))
      expect(readFileSync(r.download?.file as string, 'utf8')).toBe('downloaded by the integration test')
    }, 60_000)

    it('a file chooser, a location request and an alert are intercepted and reported', async () => {
      const { tabId, caller } = await open(
        `<p id="geo">none</p><input type="file" aria-label="Upload">` +
          `<button onclick="navigator.geolocation.getCurrentPosition(function(){document.getElementById('geo').textContent='allowed'},function(e){document.getElementById('geo').textContent='denied '+e.code})">Where am I</button>` +
          `<button onclick="alert('Saved')">Save</button>`,
      )
      expect((await clickOn(caller, tabId, 'Upload')).fileChooser).toEqual({ mode: 'selectSingle' })
      const geo = await clickOn(caller, tabId, 'Where am I')
      expect(geo.permissions).toEqual(['location'])
      await new Promise((x) => setTimeout(x, 300))
      const snap = (await caller.call('snapshot', { tabId, mode: 'full' })) as { text: string }
      expect(snap.text).toContain('denied 1') // PERMISSION_DENIED, no prompt
      expect((await clickOn(caller, tabId, 'Save')).dialog).toMatchObject({ type: 'alert', message: 'Saved' })
    }, 60_000)
  })
})
