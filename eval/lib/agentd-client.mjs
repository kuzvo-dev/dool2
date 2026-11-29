// A small client for the v2 daemon's local HTTP API (apps/agentd/src/http.ts): start one or connect to one, send a
// message and read its SSE turn events, and — in test mode only — pair a throwaway phone key and sign approval cards.

import { spawn } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from './bank.mjs'

const CLI = join(ROOT, 'apps', 'agentd', 'dist', 'cli.js')

/**
 * Start `agentd serve` as a child process with its own empty data folder and a fresh token. The brain is the offline
 * demo brain unless `brain` is given: the parent env's DOOL2_BRAIN is dropped on purpose, so a run never spends AI
 * quota by accident. Resolves once the daemon prints its URL.
 */
export async function spawnAgentd({
  brain,
  model,
  builtinBrowser = false,
  level = 'ask',
  log = () => {},
} = {}) {
  if (!existsSync(CLI)) throw new Error(`${CLI} is missing: run pnpm build first`)
  const dataDir = mkdtempSync(join(tmpdir(), 'dool2-eval-'))
  const token = randomBytes(24).toString('hex')
  const env = { ...process.env, DOOL2_DATA_DIR: dataDir, DOOL2_AGENTD_TOKEN: token }
  delete env.DOOL2_BRAIN
  delete env.DOOL2_MODEL
  if (brain) env.DOOL2_BRAIN = brain
  if (model) env.DOOL2_MODEL = model
  if (builtinBrowser) env.DOOL2_BUILTIN_BROWSER = '1'
  else delete env.DOOL2_BUILTIN_BROWSER
  const child = spawn(process.execPath, [CLI, 'serve', '--port', '0', '--level', level], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', (d) => log(String(d).trimEnd()))
  const { url, brainLabel } = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('agentd did not start within 30 s')), 30_000)
    child.stdout.on('data', (d) => {
      buf += String(d)
      const m = /agentd serving at (http:\/\/127\.0\.0\.1:\d+)\s+brain=(.*)\n/.exec(buf)
      if (m) {
        clearTimeout(timer)
        resolve({ url: m[1], brainLabel: m[2].trim() })
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`agentd exited early (${code}): ${buf.slice(-400)}`))
    })
  })
  return {
    url,
    token,
    owned: true,
    brain: brain ?? 'demo',
    brainLabel,
    async close() {
      child.kill('SIGTERM')
      await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)))
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

/** Connect to a daemon that is already running ({ url, token }). It is never paired with a test key. */
export function connectAgentd({ url, token }) {
  return { url: url.replace(/\/$/, ''), token, owned: false, brain: 'unknown', async close() {} }
}

async function call(daemon, method, path, body) {
  const r = await fetch(daemon.url + path, {
    method,
    headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const t = await r.text()
  return { status: r.status, body: t ? JSON.parse(t) : {} }
}

export const health = (daemon) => fetch(`${daemon.url}/health`).then((r) => r.json())
export const setLevel = (daemon, level) => call(daemon, 'POST', '/level', { level })

/** Parse an SSE text stream into { event, data } messages (data JSON-decoded). */
export async function* readSse(body) {
  const decoder = new TextDecoder()
  let buf = ''
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true })
    let i = buf.indexOf('\n\n')
    while (i >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      let event = 'message'
      const data = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      }
      if (data.length) {
        try {
          yield { event, data: JSON.parse(data.join('\n')) }
        } catch {
          yield { event, data: data.join('\n') }
        }
      }
      i = buf.indexOf('\n\n')
    }
  }
}

/**
 * Send one message and collect its turn: { events, result?, error? }. `signal` aborts the request (a timeout).
 * `onEvent` sees each event as it arrives.
 */
export async function sendMessage(daemon, body, { signal, onEvent = () => {} } = {}) {
  const turn = { events: [] }
  let res
  try {
    res = await fetch(`${daemon.url}/message`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (err) {
    turn.error = signal?.aborted ? 'timeout' : String(err?.message ?? err)
    return turn
  }
  if (res.status !== 200) {
    turn.error = `HTTP ${res.status}: ${await res.text()}`
    return turn
  }
  try {
    for await (const m of readSse(res.body)) {
      if (m.event === 'result') turn.result = m.data
      else if (m.event === 'error') turn.error = m.data?.error ?? String(m.data)
      else {
        turn.events.push(m.data)
        onEvent(m.data)
      }
    }
  } catch (err) {
    turn.error = signal?.aborted ? 'timeout' : String(err?.message ?? err)
  }
  return turn
}

/**
 * A throwaway phone key for test mode. Pairs its public half with the daemon so the daemon can verify signatures.
 * Only ever used on a daemon this runner started itself (its own empty data folder), never on a person's daemon:
 * pairing replaces the device key the daemon trusts.
 */
export async function pairTestPhone(daemon) {
  if (!daemon.owned) throw new Error('test approvals need a daemon this runner started (--spawn)')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const r = await call(daemon, 'POST', '/pair', {
    deviceId: 'eval-test-phone',
    label: 'eval test key',
    publicKeyPem,
    pairedAt: Date.now(),
  })
  if (r.status !== 200) throw new Error(`pairing the test key failed: ${JSON.stringify(r.body)}`)
  return {
    /** Sign a card hash the way the phone does (Ed25519 over the 32 raw hash bytes) and submit it. */
    async approve(hash) {
      const signature = sign(null, Buffer.from(hash, 'hex'), createPrivateKey(privateKeyPem)).toString(
        'base64',
      )
      return call(daemon, 'POST', '/approve', { hash, signature })
    },
  }
}
