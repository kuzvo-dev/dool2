// A small local HTTP API over an Agentd session. Loopback only (127.0.0.1), a bearer token on every endpoint but
// /health, and Host/Origin checks — the posture of a normal local daemon, so a web page in the user's browser cannot
// drive it. Endpoints:
//
//   GET  /health                      -> { ok: true }                      (no token)
//   POST /pair { deviceId, publicKeyPem, label?, pairedAt, proof? } -> PairResponse. Registers the phone's device
//                                               PUBLIC key so later approvals can be verified. Transfers only the public
//                                               key; a body carrying a private key is refused. Once a phone is paired, a
//                                               different key needs `proof`, signed by the paired key (device-change.ts).
//                                               This is the network half of @dool2/phone pairDevice (DeviceRegistrar).
//   POST /message { message, url?, level?, approved? }  -> SSE stream of turn events, one `data:` JSON object per
//                                               event, then a final `event: result` with the SendResult summary.
//                                               `approved` is the envelope hashes already signed via /approve, so the
//                                               engine resumes exactly those actions (ADR 0047). `level` may only
//                                               make this turn stricter than the session level; raising it is
//                                               POST /level's job (full-auto needs the signed consent there).
//   POST /approve { hash, signature } -> the ApproveResult (phone signature verified + consumed)
//   GET  /pending                     -> the approval cards still awaiting a signature
//   POST /stop                        -> the big stop (ADR 0064): stop the turn, its sub-agents, waiting approvals,
//                                        hand-offs and sheets; returns what was stopped (StopSummary)
//   GET  /drafts                      -> the review-pending learned site-skill drafts + the library coverage KPIs
//   GET  /memory                      -> what Dool2 knows (ADR 0061): every ledger line, newest first
//   POST /memory { kind, what, value, source?, nextCheckAt? } -> add/replace a line the person wrote
//   POST /memory/watch { id, watch }  -> whether the proactive check looks after a done line
//   DELETE /memory/<id>               -> delete a line
//   GET  /asks                        -> the cards waiting for the person (ADR 0063)
//   POST /answer { id, answers }      -> answer a card; the waiting turn goes on. { id, dismiss: true } closes it
//   GET  /routines                    -> the person's routines (ADR 0069): RRULE, request, next run
//   POST /routines { rrule, prompt }  -> add one (an RRULE it cannot read is refused with the reason)
//   POST /routines/enable { id, enabled }, DELETE /routines/<id>
//   POST /proactive/tick              -> do what is due now (the hourly check of done lines, due routines)
//   GET  /tasks                       -> background task sessions (ADR 0062): status and the report each ended with
//   POST /tasks/cancel { id }         -> cancel a running background task
//   POST /drafts/approve {id}         -> write the draft as a user-local skill and reload the library
//   POST /drafts/discard {id}         -> drop the draft
//
// Streaming uses Server-Sent Events: each AgentdEvent is written as it is emitted, so a client (the desktop app, or a
// phone watching) sees text and tool calls live. Secrets never appear in any event or response.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Agentd, AgentdEvent } from './agentd.js'
import type { ProactiveRunner } from './routines.js'

export interface HttpServerOptions {
  agentd: Agentd
  /** The bearer token required on every endpoint but /health. Generate a random one per launch if you have none. */
  token: string
  /** Port to bind on 127.0.0.1. 0 picks a free port (read it back from address()). Default 0. */
  port?: number
  /** Optional log sink for one-line notes. */
  log?: (line: string) => void
  /** Routines and the proactive check (ADR 0069). Omitted → the /routines endpoints answer 404. */
  proactive?: ProactiveRunner
}

export interface RunningHttpServer {
  server: Server
  url: string
  port: number
  close(): Promise<void>
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

/** Start the local HTTP API. Resolves once it is listening. */
export function startHttpServer(opts: HttpServerOptions): Promise<RunningHttpServer> {
  const log = opts.log ?? (() => {})
  const server = createServer((req, res) => {
    handle(req, res, opts, log).catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
    })
  })

  return new Promise((resolve) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      const url = `http://127.0.0.1:${port}`
      log(`agentd listening on ${url}`)
      resolve({
        server,
        url,
        port,
        close: () => new Promise<void>((done, fail) => server.close((e) => (e ? fail(e) : done()))),
      })
    })
  })
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  opts: HttpServerOptions,
  log: (line: string) => void,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname

  // Host/Origin checks: reject anything that is not a loopback host, and any cross-origin browser request.
  if (!hostAllowed(req)) return void sendJson(res, 403, { error: 'host not allowed' })
  if (!originAllowed(req)) return void sendJson(res, 403, { error: 'origin not allowed' })

  if (req.method === 'GET' && path === '/health') {
    return void sendJson(res, 200, { ok: true, level: opts.agentd.level })
  }

  // Everything else needs the token.
  if (!tokenOk(req, opts.token)) return void sendJson(res, 401, { error: 'unauthorized' })

  // Pairing (ADR 0043/0047): the phone registers its device PUBLIC key so the daemon can verify later signatures. The
  // body is a @dool2/phone PairRequest; only the public key is used. The token + Host/Origin checks above gate the
  // FIRST registration. After that the token is not enough: Agentd.registerDevice refuses a different key unless the
  // body carries a device-change proof signed by the paired key. A private key in the body is refused outright —
  // pairing is public-key only.
  if (req.method === 'POST' && path === '/pair') {
    const body = await readJson(req)
    const publicKeyPem = typeof body.publicKeyPem === 'string' ? body.publicKeyPem : undefined
    if (!publicKeyPem?.includes('PUBLIC KEY')) {
      return void sendJson(res, 400, { ok: false, reason: 'publicKeyPem (SPKI Ed25519 PEM) is required' })
    }
    if (publicKeyPem.includes('PRIVATE')) {
      return void sendJson(res, 400, { ok: false, reason: 'pairing transfers only the public key' })
    }
    const proof =
      body.proof && typeof body.proof === 'object'
        ? (body.proof as Parameters<Agentd['registerDevice']>[1])
        : undefined
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '(unnamed)'
    const result = opts.agentd.registerDevice(publicKeyPem, proof)
    log(`pair device ${deviceId} -> ${result.ok ? (result.replaced ? 'replaced' : 'ok') : result.reason}`)
    if (!result.ok) return void sendJson(res, 403, result)
    return void sendJson(res, 200, { ok: true })
  }

  if (req.method === 'GET' && path === '/pending') {
    return void sendJson(res, 200, { pending: opts.agentd.pending() })
  }

  // The learn-by-watching review surface: the review-pending site-skill drafts + the library KPIs for the dashboard.
  if (req.method === 'GET' && path === '/drafts') {
    return void sendJson(res, 200, { drafts: opts.agentd.drafts(), coverage: opts.agentd.coverage() })
  }

  // Routines and the proactive check (ADR 0069).
  const pro = opts.proactive
  if (pro && req.method === 'GET' && path === '/routines') {
    return void sendJson(res, 200, { routines: pro.routines(), due: pro.dueLines().map((e) => e.id) })
  }
  if (pro && req.method === 'POST' && path === '/routines') {
    const body = await readJson(req)
    if (typeof body.rrule !== 'string' || typeof body.prompt !== 'string') {
      return void sendJson(res, 400, { error: 'rrule and prompt are required' })
    }
    const r = pro.addRoutine(body.rrule, body.prompt)
    return void sendJson(res, r.ok ? 200 : 400, r)
  }
  if (pro && req.method === 'POST' && path === '/routines/enable') {
    const body = await readJson(req)
    if (typeof body.id !== 'string' || typeof body.enabled !== 'boolean') {
      return void sendJson(res, 400, { error: 'id and enabled are required' })
    }
    const ok = pro.setRoutineEnabled(body.id, body.enabled)
    return void sendJson(res, ok ? 200 : 404, { ok })
  }
  if (pro && req.method === 'POST' && path === '/routines/update') {
    const body = await readJson(req)
    if (typeof body.id !== 'string') return void sendJson(res, 400, { error: 'id is required' })
    const r = pro.updateRoutine(body.id, {
      ...(typeof body.rrule === 'string' ? { rrule: body.rrule } : {}),
      ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}),
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    })
    return void sendJson(res, r.ok ? 200 : 400, r)
  }
  if (pro && req.method === 'DELETE' && path.startsWith('/routines/')) {
    const ok = pro.removeRoutine(decodeURIComponent(path.slice('/routines/'.length)))
    return void sendJson(res, ok ? 200 : 404, { ok })
  }
  if (pro && req.method === 'POST' && path === '/proactive/tick') {
    return void sendJson(res, 200, { notes: await pro.tick() })
  }

  // Cards to the person (ADR 0063).
  if (req.method === 'GET' && path === '/asks') {
    return void sendJson(res, 200, { asks: opts.agentd.asks() })
  }
  if (req.method === 'POST' && path === '/answer') {
    const body = await readJson(req)
    if (typeof body.id !== 'string') return void sendJson(res, 400, { error: 'id is required' })
    if (body.dismiss === true) {
      const ok = opts.agentd.dismissAsk(body.id)
      return void sendJson(res, ok ? 200 : 404, { ok })
    }
    if (!Array.isArray(body.answers)) return void sendJson(res, 400, { error: 'answers are required' })
    const result = opts.agentd.answer(body.id, body.answers as Parameters<Agentd['answer']>[1])
    return void sendJson(res, result.ok ? 200 : result.reason === 'unknown-card' ? 404 : 400, result)
  }

  // Background task sessions (ADR 0062).
  if (req.method === 'GET' && path === '/tasks') {
    return void sendJson(res, 200, { tasks: opts.agentd.tasks() })
  }
  if (req.method === 'POST' && path === '/tasks/cancel') {
    const body = await readJson(req)
    if (typeof body.id !== 'string') return void sendJson(res, 400, { error: 'id is required' })
    const ok = opts.agentd.cancelTask(body.id)
    return void sendJson(res, ok ? 200 : 404, { ok })
  }

  // What Dool2 knows (ADR 0061): the memory screen and the `memory` tool share this ledger.
  if (req.method === 'GET' && path === '/memory') {
    return void sendJson(res, 200, { entries: opts.agentd.memory() })
  }
  if (req.method === 'POST' && path === '/memory/watch') {
    const body = await readJson(req)
    if (typeof body.id !== 'string' || typeof body.watch !== 'boolean') {
      return void sendJson(res, 400, { error: 'id and watch are required' })
    }
    const ok = opts.agentd.setWatch(body.id, body.watch)
    return void sendJson(res, ok ? 200 : 404, { ok })
  }
  if (req.method === 'POST' && path === '/memory') {
    const body = await readJson(req)
    const kind = body.kind
    if (kind !== 'fact' && kind !== 'done' && kind !== 'pref') {
      return void sendJson(res, 400, { error: 'kind must be fact, done or pref' })
    }
    if (typeof body.what !== 'string' || typeof body.value !== 'string') {
      return void sendJson(res, 400, { error: 'what and value are required' })
    }
    const nextCheckAt = typeof body.nextCheckAt === 'number' ? body.nextCheckAt : undefined
    const result = opts.agentd.remember({
      kind,
      what: body.what,
      value: body.value,
      ...(typeof body.source === 'string' ? { source: body.source } : {}),
      ...(nextCheckAt !== undefined ? { nextCheckAt } : {}),
    })
    return void sendJson(res, result.ok ? 200 : 400, result)
  }
  if (req.method === 'DELETE' && path.startsWith('/memory/')) {
    const ok = opts.agentd.forget(decodeURIComponent(path.slice('/memory/'.length)))
    return void sendJson(res, ok ? 200 : 404, { ok })
  }

  // Approve a draft into a user-local skill (active from the next turn), or discard it. Body: { id }.
  if (req.method === 'POST' && (path === '/drafts/approve' || path === '/drafts/discard')) {
    const body = await readJson(req)
    if (typeof body.id !== 'string') return void sendJson(res, 400, { error: 'id is required' })
    if (path === '/drafts/discard') return void sendJson(res, 200, { ok: opts.agentd.discardDraft(body.id) })
    const result = opts.agentd.approveDraft(body.id)
    return void sendJson(res, result.ok ? 200 : 404, result)
  }

  // Autonomy level change (ADR 0047). Raising to full-auto requires a phone-signed consent in the body; ask/auto do
  // not. On refusal the daemon stays at the previous level and returns a machine reason.
  if (req.method === 'POST' && path === '/level') {
    const body = await readJson(req)
    if (body.level !== 'ask' && body.level !== 'auto' && body.level !== 'full') {
      return void sendJson(res, 400, { error: 'level must be ask, auto or full' })
    }
    const consent =
      body.consent && typeof body.consent === 'object'
        ? (body.consent as Parameters<Agentd['setLevel']>[1])
        : undefined
    const result = opts.agentd.setLevel(body.level, consent)
    log(`setLevel ${body.level} -> ${result.ok ? 'ok' : result.reason}`)
    return void sendJson(res, result.ok ? 200 : 400, result)
  }

  // The big stop (ADR 0064): everything Dool2 is doing, at once. Returns what was stopped.
  if (req.method === 'POST' && path === '/stop') {
    return void sendJson(res, 200, { ok: true, stopped: opts.agentd.stopAll() })
  }

  // Turn full-auto off (a revoke or a device lock).
  if (req.method === 'POST' && path === '/revoke-full-auto') {
    opts.agentd.revokeFullAuto()
    return void sendJson(res, 200, { ok: true, level: opts.agentd.level })
  }

  // The current spend state: won spent this period, the user cap, and the effective cap = min(user, org).
  if (req.method === 'GET' && path === '/spending') {
    return void sendJson(res, 200, opts.agentd.spending())
  }

  // Spending cap: onboarding sets it unsigned ({ cap }), and lowering it later needs no signature either; raising it
  // (or changing its period) after a phone paired requires a phone-signed update ({ update }).
  if (req.method === 'POST' && path === '/spending-cap') {
    const body = await readJson(req)
    if (body.update && typeof body.update === 'object') {
      const result = opts.agentd.updateSpendingCap(body.update as Parameters<Agentd['updateSpendingCap']>[0])
      log(`updateSpendingCap -> ${result.ok ? 'ok' : result.reason}`)
      return void sendJson(res, result.ok ? 200 : 400, result)
    }
    const cap = body.cap as { amountKrw?: unknown; period?: unknown } | undefined
    if (!cap || typeof cap.amountKrw !== 'number' || (cap.period !== 'day' && cap.period !== 'month')) {
      return void sendJson(res, 400, { error: 'cap { amountKrw: number, period: day|month } is required' })
    }
    if (!Number.isFinite(cap.amountKrw) || cap.amountKrw < 0) {
      return void sendJson(res, 400, { error: 'cap.amountKrw must be a non-negative number' })
    }
    const set = opts.agentd.setSpendingCap({ amountKrw: cap.amountKrw, period: cap.period })
    log(`setSpendingCap -> ${set.ok ? 'ok' : set.reason}`)
    if (!set.ok) return void sendJson(res, 403, set)
    return void sendJson(res, 200, { ok: true, ...opts.agentd.spending() })
  }

  if (req.method === 'POST' && path === '/approve') {
    const body = await readJson(req)
    const hash = typeof body.hash === 'string' ? body.hash : undefined
    const signature = typeof body.signature === 'string' ? body.signature : undefined
    if (!hash || !signature) return void sendJson(res, 400, { error: 'hash and signature are required' })
    const result = opts.agentd.approve(hash, signature)
    log(`approve ${hash.slice(0, 12)}… -> ${result.ok ? 'ok' : result.reason}`)
    return void sendJson(res, result.ok ? 200 : 400, result)
  }

  if (req.method === 'POST' && path === '/message') {
    const body = await readJson(req)
    const message = typeof body.message === 'string' ? body.message : undefined
    if (!message) return void sendJson(res, 400, { error: 'message is required' })
    const sendOpts: Parameters<Agentd['send']>[1] = {}
    if (typeof body.url === 'string') sendOpts.url = body.url
    // Lower-only: send() clamps a per-turn level to the session level, so this cannot bypass /level's consent.
    if (body.level === 'ask' || body.level === 'auto' || body.level === 'full') sendOpts.level = body.level
    // Resume (ADR 0047): hashes the phone already signed via /approve. send() keeps only the ones the daemon has
    // actually recorded as approved, so a client cannot fake an approval by passing an arbitrary hash here.
    if (Array.isArray(body.approved)) {
      sendOpts.approved = body.approved.filter((h): h is string => typeof h === 'string')
    }
    return void (await streamTurn(res, opts.agentd, message, sendOpts, log))
  }

  sendJson(res, 404, { error: 'not found' })
}

/** Run a turn and stream each event as an SSE message, then a final `result` event with the SendResult. */
async function streamTurn(
  res: ServerResponse,
  agentd: Agentd,
  message: string,
  sendOpts: Parameters<Agentd['send']>[1],
  log: (line: string) => void,
): Promise<void> {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const write = (event: AgentdEvent): void => {
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  try {
    const result = await agentd.send(message, { ...sendOpts, onEvent: write })
    res.write(`event: result\ndata: ${JSON.stringify(result)}\n\n`)
    log(`turn done: stop=${result.stop} approvals=${result.approvalsNeeded.length}`)
  } catch (err) {
    res.write(
      `event: error\ndata: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`,
    )
  } finally {
    res.end()
  }
}

// --- security helpers ---------------------------------------------------------------------------------------------

function hostAllowed(req: IncomingMessage): boolean {
  const host = req.headers.host
  if (!host) return true // no Host header (e.g. a raw local client) is fine on a loopback socket
  const name = host.split(':')[0] ?? ''
  return LOOPBACK_HOSTS.has(name)
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true // non-browser clients send no Origin
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

function tokenOk(req: IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization
  if (auth?.startsWith('Bearer ')) return safeEqual(auth.slice('Bearer '.length), token)
  return false
}

/** Constant-time-ish string compare, so the token check does not leak length/prefix via timing. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// --- body helpers -------------------------------------------------------------------------------------------------

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 1_000_000) throw new Error('request body too large')
    chunks.push(chunk as Buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    throw new Error('invalid JSON body')
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(text)
}
