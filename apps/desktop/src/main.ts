// Dool2 v2 desktop — the Electron main process. It owns the in-process daemon (a @dool2/agentd Session, session.ts),
// opens one chat window, and bridges the window to the daemon over a few IPC channels (preload.cts). The browser
// Dool2 drives is INVISIBLE (Dool2's own hidden Chromium, ADR 0046); the window shows a live mirror only while the
// user opens the "watch Dool2's browser" pane. The AI is the person's choice in settings (brain-settings.ts, ADR 0067):
// an installed official program (Claude Code or Codex), their own API key, or the offline demo. The smoke
// screenshot runs the scripted demo brain (demo.ts) with no network.

import { randomInt } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  connectionsProvider,
  type DaemonStore,
  type HandoffChange,
  hiddenRunner,
  InMemoryRoutineStore,
  openDaemonStore,
  PhoneLife,
  type ProactiveNote,
  ProactiveRunner,
  type RelayBridge,
  skillDirs,
  startRelayBridge,
} from '@dool2/agentd'
import type { AutonomyLevel } from '@dool2/core'
import type { Lang } from '@dool2/i18n'
import { exportDevice, generateDevice, importDevice, type StoredDevice } from '@dool2/protocol/e2e'
import { OFFICIAL_RELAY } from '@dool2/protocol/link'
import { PAIRING_OFFER_VERSION, pairingUrl } from '@dool2/protocol/pair-rpc'
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
} from 'electron'
import * as QRCode from 'qrcode'
import { BrainSettings } from './brain-settings.js'
import { demoBrain } from './demo.js'
import { demoAskCard } from './locales/ask-demo.js'
import { demoDraftsSnapshot } from './locales/drafts-demo.js'
import { demoHandoff } from './locales/handoff-demo.js'
import { mainText } from './locales/main.js'
import { demoMemory } from './locales/memory-demo.js'
import { createSession, type Session } from './session.js'

const here = dirname(fileURLToPath(import.meta.url))
const SMOKE = process.env.DOOL2_SMOKE === '1'
/** Dool2's own hidden browser is on by default (ADR 0067); DOOL2_BUILTIN_BROWSER=0 turns it off. Off in smoke. */
const BUILTIN_BROWSER = !SMOKE && !/^(0|false|off|no)$/i.test(process.env.DOOL2_BUILTIN_BROWSER ?? '')
/** The tab the smoke run should capture (DOOL2_SMOKE_VIEW=me screenshots the phone-pairing screen). Empty = the chat. */
const SMOKE_VIEW = process.env.DOOL2_SMOKE_VIEW ?? ''

/** The first short code the phone enters to pair, from the OS CSPRNG. One-time, 10 minutes, five tries: the relay
 *  bridge spends it on the first pairing and then issues fresh ones (shown via relayBridge.pairingCode()). */
const PAIRING_CODE = SMOKE ? '428 155' : spacedCode(String(randomInt(0, 1_000_000)).padStart(6, '0'))
/** The code without the display space — what the phone actually sends and the relay bridge checks. */
const PAIRING_DIGITS = PAIRING_CODE.replace(/\D/g, '')
/** The relay to reach phones through. Set DOOL2_RELAY to a reachable relay to turn the QR into a working one; without
 *  it the screen shows the code and (in smoke) a sample QR, but no live relay connection is opened. */
const RELAY_URL = process.env.DOOL2_RELAY ?? ''

/** A 6-digit code as the pairing screen shows it: two groups of three. */
function spacedCode(digits: string): string {
  return digits.replace(/(\d{3})(\d{3})/, '$1 $2')
}

function uiLang(): Lang {
  const first = app.getPreferredSystemLanguages()[0]?.toLowerCase() ?? ''
  // Korean-first (ADR 0029): a Korean OS starts in Korean, everything else in English for now.
  return first.startsWith('ko') ? 'ko' : 'en'
}

function dataDir(): string {
  return process.env.DOOL2_DATA_DIR ?? join(homedir(), '.dool2')
}

let session: Session | undefined
/** The daemon store (paired phones, connections, vault) under the data folder; not opened in smoke. */
let store: DaemonStore | undefined
/** The outbound relay connection a phone pairs through, when a relay is configured (DOOL2_RELAY). */
let relayBridge: RelayBridge | undefined
let win: BrowserWindow | undefined
/** Stops the live browser mirror (screencast or its screenshot fallback) while the pane is open; set only then. */
let mirrorStop: (() => Promise<void>) | undefined
let starting: Promise<void> | undefined
let level: AutonomyLevel = 'ask'
/** The person's AI choice (ADR 0067): which installed program or API key runs, switched from the settings screen. */
let brains: BrainSettings | undefined

async function createWindow(): Promise<BrowserWindow> {
  const w = new BrowserWindow({
    // Matches the design preview (docs/design/screens/src/PC.dc.html, 1440×900) so the 3-column layout breathes.
    width: 1440,
    height: 900,
    minWidth: 860,
    minHeight: 560,
    title: mainText(uiLang()).appName,
    backgroundColor: '#ffffff',
    show: !SMOKE,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep painting while hidden, so the smoke screenshot of an unshown window still captures.
      backgroundThrottling: !SMOKE,
    },
  })
  // Links open in the default browser; the window itself never navigates away from the app.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  await w.loadFile(join(here, 'renderer', 'index.html'))
  return w
}

/** Open the live mirror: subscribe to the hidden browser's screencast frames and forward each to the window. */
async function startMirror(w: BrowserWindow): Promise<void> {
  if (mirrorStop || starting || !session) return
  const s = session
  starting = (async () => {
    mirrorStop = await s.watchBrowser((frame) => {
      if (!w.isDestroyed()) w.webContents.send('dool2:browser-frame', frame)
    })
  })()
  try {
    await starting
  } finally {
    starting = undefined
  }
}

/** Close the live mirror: stop the screencast and drop the subscription. */
async function stopMirror(): Promise<void> {
  await starting?.catch(() => {})
  const stop = mirrorStop
  mirrorStop = undefined
  if (stop) await stop().catch(() => {})
}

/** The phone-app URL the QR encodes: the live relay offer when a relay is connected, else a sample offer in smoke
 *  (so the screenshot shows a QR with no network), else none. */
function pairingOfferUrl(): string | undefined {
  if (relayBridge && RELAY_URL) return relayBridge.offerUrl(`${RELAY_URL}/app`)
  if (SMOKE) {
    return pairingUrl(`${OFFICIAL_RELAY}/app`, {
      v: PAIRING_OFFER_VERSION,
      relay: OFFICIAL_RELAY,
      room: 'SAMPLEroomSAMPLEr',
      boxPub: 'SAMPLEboxSAMPLEboxSAMPLEboxSAMPL',
      code: PAIRING_DIGITS,
    })
  }
  return undefined
}

/** The bare base64url(JSON) v1 PairInvite the ALREADY-INSTALLED phone app scans: live from the relay bridge, or a
 *  sample in smoke (so the screenshot shows the second QR offline), else none. No `#d2p=` wrapper — the shipped app's
 *  `startPairing` reads the bare token. */
function legacyInviteToken(): string | undefined {
  if (relayBridge && RELAY_URL) return relayBridge.legacyInviteToken()
  if (SMOKE) {
    const invite = {
      pc: 'SAMPLEroomSAMPLEr',
      k: 'SAMPLEboxSAMPLEboxSAMPLEboxSAMPL',
      s: 'SAMPLEsecretSAMPLEsecret',
      n: 'Dool2 PC',
      r: OFFICIAL_RELAY,
    }
    return Buffer.from(JSON.stringify(invite), 'utf8')
      .toString('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  }
  return undefined
}

/** Render a URL as an inline SVG QR, cached per URL (the offer is stable for the life of the relay connection). */
const qrCache = new Map<string, string>()
async function qrSvgFor(url: string): Promise<string | undefined> {
  const hit = qrCache.get(url)
  if (hit) return hit
  try {
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
    qrCache.set(url, svg)
    return svg
  } catch {
    return undefined
  }
}

/** Open the outbound relay connection so a real phone can pair + sign over the internet, when DOOL2_RELAY is set. */
async function startRelayIfConfigured(): Promise<void> {
  if (!RELAY_URL || SMOKE || !session) return
  try {
    // Keep the relay identity across restarts, so phones paired before still reach this PC's room.
    const saved = store?.relayDevice<StoredDevice>()
    const keys = saved ? await importDevice(saved) : await generateDevice(true)
    if (store && !saved) store.saveRelayDevice(await exportDevice(keys))
    const agentd = session.agentd
    // The store app's Feed / Ideas / Goals / Library tabs (ADR 0081): routine results, the memory ledger, the
    // routines and the files Dool2 saved in its own folder (browser downloads and printed PDFs).
    phoneLife = new PhoneLife({
      memory: agentd.memoryLedger,
      routines: () => agentd.routineRunner(),
      tasks: () => agentd.tasks(),
      ...(store ? { store } : {}),
      fileDirs: [join(dataDir(), 'downloads'), join(dataDir(), 'prints')],
      run: hiddenRunner(agentd),
      ...(store
        ? {
            watch: { on: () => store?.proactiveCheckOn() ?? true, set: (on) => store?.setProactiveCheck(on) },
          }
        : {}),
      notify: tellNote,
    })
    relayBridge = await startRelayBridge({
      agentd: session.agentd,
      life: phoneLife,
      relayUrl: RELAY_URL,
      keys,
      ...(store ? { store } : {}),
      pairingCode: PAIRING_DIGITS,
      // The shipped phone app's vault screen + phone-first login sheets run against the engine's own vault over the
      // relay (secret -> vault only, never the AI). Present only when the built-in browser is on (else no real vault).
      ...(session.vault ? { vault: session.vault } : {}),
      // The phone's connections page (ADR 0014): the service cards that ship with the skills, connected once the vault
      // holds a login for the site or the person marked them.
      connections: connectionsProvider({
        dirs: skillDirs(dataDir()),
        ...(session.vault ? { vault: session.vault } : {}),
        ...(uiLang() === 'ko' ? { region: 'KR' as const } : {}),
      }),
      // "Report a problem" from the store app is kept here, for the person to send (ADR 0083).
      reportDir: join(dataDir(), 'reports'),
      appVersion: app.getVersion(),
      log: (l) => console.log(`[relay] ${l}`),
    })
    console.log(`[relay] joined ${RELAY_URL} room ${relayBridge.room.slice(0, 8)}…`)
  } catch (err) {
    console.error(`[relay] could not join ${RELAY_URL}:`, err instanceof Error ? err.message : err)
  }
}

/** The store app's life tabs (ADR 0081), when the relay is on. */
let phoneLife: PhoneLife | undefined

/**
 * Something a routine or the proactive check found: the desktop chat, the phone (ADR 0075) and the phone's feed.
 */
function tellNote(note: ProactiveNote): void {
  if (win && !win.isDestroyed()) win.webContents.send('dool2:event', { type: 'text', text: note.text })
  relayBridge?.notify({
    source: note.source,
    text: note.text,
    at: note.at,
    ...(note.routineId !== undefined ? { routineId: note.routineId } : {}),
  })
  phoneLife?.addNote(note)
}

/** The tray icon with the big stop (kept referenced so it is not garbage-collected). */
let tray: Tray | undefined
/** The global shortcut for the big stop (ADR 0064), from anywhere on the PC. */
const STOP_SHORTCUT = 'CommandOrControl+Shift+Escape'

/**
 * The big stop (ADR 0064) on the PC: the pane's Stop button, the tray menu and a global shortcut all call
 * agentd.stopAll(). Whatever screen stopped it (this PC or the phone), the window is told what was stopped.
 */
function registerStop(): void {
  const agentd = session?.agentd
  if (!agentd) return
  agentd.onStopped((summary) => {
    if (win && !win.isDestroyed()) win.webContents.send('dool2:stopped', summary)
  })
  ipcMain.handle('dool2:stop', () => agentd.stopAll())
  if (SMOKE) return
  const text = mainText(uiLang())
  try {
    tray = new Tray(
      join(here, '..', 'assets', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'),
    )
    tray.setToolTip(text.appName)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: text.trayStop, accelerator: STOP_SHORTCUT, click: () => agentd.stopAll() },
        { type: 'separator' },
        { label: text.trayOpen, click: () => win?.show() },
      ]),
    )
  } catch (err) {
    console.error('[tray] could not show the tray icon:', err instanceof Error ? err.message : err)
  }
  if (!globalShortcut.register(STOP_SHORTCUT, () => agentd.stopAll()))
    console.error(`[stop] the shortcut ${STOP_SHORTCUT} is taken by another app`)
}

/** The handed-over tab shown in the pane ("show on this PC"), and how to stop showing it. */
let handoffShown: { tabId: number; stop: () => void } | undefined

/**
 * Tab hand-offs (ADR 0056): tell the window when one starts or ends (whichever turn asked: this chat or the phone), and
 * let the person show the tab live in the pane, act on it and press Done. Frames reuse the mirror's channel; they are
 * forwarded to the window only, never logged or written.
 */
function registerHandoffIpc(): void {
  const handoff = session?.agentd.handoff
  if (!handoff) return
  handoff.onChange((change: HandoffChange) => {
    if (change.type === 'end' && handoffShown?.tabId === change.view.tabId) {
      handoffShown.stop()
      handoffShown = undefined
    }
    if (win && !win.isDestroyed()) win.webContents.send('dool2:handoff', change)
  })
  ipcMain.handle('dool2:handoff-show', async (_e, tabId: number, on: boolean) => {
    handoffShown?.stop()
    handoffShown = undefined
    if (!on || !win) return false
    const w = win
    // The pane shows the handed-over tab instead of the general mirror while it is on.
    await stopMirror()
    const stop = await handoff.watch(Number(tabId), (frame) => {
      if (!w.isDestroyed())
        w.webContents.send('dool2:browser-frame', frame ? `data:image/jpeg;base64,${frame.data}` : null)
    })
    if (!stop) return false
    handoff.claim(Number(tabId))
    handoffShown = { tabId: Number(tabId), stop }
    return true
  })
  ipcMain.handle('dool2:handoff-input', (_e, tabId: number, input: unknown) =>
    handoff.input(Number(tabId), input),
  )
  ipcMain.handle('dool2:handoff-done', (_e, tabId: number) => handoff.done(Number(tabId), 'pc'))
}

/** Smoke (DOOL2_SMOKE_VIEW=handoff): a demo hand-off card and its still, so the screenshot shows the hand-off view. */
function smokeHandoff(w: BrowserWindow): void {
  const demo = demoHandoff(uiLang())
  w.webContents.send('dool2:handoff', demo.change)
  w.webContents.send('dool2:browser-frame', demo.frame)
}

/** Whether this PC can check the OS user before forgetting the phone (Touch ID on a Mac). */
function canCheckOsUser(): boolean {
  try {
    return process.platform === 'darwin' && systemPreferences.canPromptTouchID()
  } catch {
    return false
  }
}

/**
 * Lost-phone recovery (ADR 0065), from this PC only: the window's confirm sheet, then presence — Touch ID where the OS
 * has it, otherwise the recovery code shown at first pairing. There is no relay or phone path to this.
 */
function registerForgetPhone(): void {
  ipcMain.handle('dool2:recovery-code-kept', () => session?.agentd.recoveryCodeShown())
  ipcMain.handle('dool2:forget-phone', async (_e, code?: string) => {
    const agentd = session?.agentd
    if (!agentd) return { ok: false, reason: 'no-device' }
    if (typeof code === 'string' && code.trim()) {
      return agentd.forgetDevice({ via: 'recovery-code', code }, { confirmed: true })
    }
    if (!canCheckOsUser()) return { ok: false, reason: 'code-needed' }
    try {
      await systemPreferences.promptTouchID(mainText(uiLang()).forgetReason)
    } catch {
      return { ok: false, reason: 'not-confirmed' }
    }
    return agentd.forgetDevice({ via: 'os-user' }, { confirmed: true })
  })
}

function registerIpc(): void {
  // The level as the daemon runs it: a paired phone may have changed it (ADR 0083).
  ipcMain.handle('dool2:config', () => ({
    lang: uiLang(),
    level: session?.agentd.level ?? level,
    smoke: SMOKE,
    view: SMOKE_VIEW,
  }))

  // The pairing screen: the QR the phone scans (relay + room + daemon key + code), the 6-digit code as a fallback, and
  // whether a phone has already paired (a device key is registered via the relay). The QR encodes the phone-app URL
  // with the offer in its fragment — never the daemon's loopback token. When a relay is configured the offer is live
  // (from the outbound relay bridge); in the smoke run a sample offer stands in so the screenshot shows a QR offline.
  ipcMain.handle('dool2:pairing', async () => {
    const paired = relayBridge?.paired() ?? session?.agentd.hasDevice() ?? false
    // Read the code first: it rolls a spent, expired or locked code over, so the QR below carries the same one.
    const code = relayBridge ? spacedCode(relayBridge.pairingCode()) : PAIRING_CODE
    const offerUrl = pairingOfferUrl()
    const qrSvg = offerUrl ? await qrSvgFor(offerUrl) : undefined
    // The v1-compat QR for the ALREADY-INSTALLED phone app: the bare base64url(JSON) PairInvite its scanner reads (no
    // #d2p= wrapper). Live from the relay bridge; a sample stands in during smoke so the screenshot shows it offline.
    const legacyToken = legacyInviteToken()
    const legacyQrSvg = legacyToken ? await qrSvgFor(legacyToken) : undefined
    // Lost-phone recovery (ADR 0065): the recovery code is shown on this PC only, never sent to a phone.
    const recoveryCode = SMOKE_VIEW === 'forget' ? 'SAMP-LE7K-Q2M9-XD4T' : session?.agentd.recoveryCode()
    return {
      code,
      paired: paired || SMOKE_VIEW === 'forget',
      ...(recoveryCode ? { recoveryCode } : {}),
      osCheck: canCheckOsUser(),
      ...(offerUrl ? { offerUrl } : {}),
      ...(qrSvg ? { qrSvg } : {}),
      ...(legacyQrSvg ? { legacyQrSvg } : {}),
    }
  })

  // The person started typing: start the AI ahead of the message (ADR 0073). Best effort, never waits on the brain.
  ipcMain.handle('dool2:typing', () => {
    if (!session || SMOKE) return
    void session.agentd.prewarm()
  })

  ipcMain.handle('dool2:send', async (_e, text: string) => {
    if (!session || !win) return
    const w = win
    // No per-turn level: the turn runs at the daemon's own level, which setLevel() gates (ADR 0047).
    await session.agentd.send(text, {
      onEvent: (event) => {
        // Push each new approval card to a paired v1-compat phone too, so the already-installed app can sign it.
        if (event.type === 'approvalNeeded') relayBridge?.announceLegacyApproval(event.card)
        if (!w.isDestroyed()) w.webContents.send('dool2:event', event)
      },
    })
  })

  // The AI choice (ADR 0067): every option on this computer with its state, and which runs. The smoke run shows a
  // fixed sample so the screenshot does not depend on what this computer has installed.
  ipcMain.handle('dool2:brains', async () => {
    if (SMOKE || !brains)
      return {
        current: 'claude',
        options: [
          { id: 'claude', state: 'ready' },
          { id: 'codex', state: 'ready' },
          { id: 'pi', state: 'needs-key' },
          { id: 'demo', state: 'ready' },
        ],
      }
    return brains.screen()
  })
  ipcMain.handle('dool2:set-brain', async (_e, choice: string, apiKey?: string) => {
    if (SMOKE || !brains) return { ok: false, error: 'not-ready' }
    if (!['claude', 'codex', 'pi', 'demo'].includes(choice)) return { ok: false, error: 'not-ready' }
    const r = await brains.choose(
      choice as 'claude' | 'codex' | 'pi' | 'demo',
      typeof apiKey === 'string' ? apiKey : undefined,
    )
    // The new AI starts now, ahead of the next message (ADR 0073).
    void session?.agentd.prewarm()
    return r
  })

  ipcMain.handle('dool2:set-level', (_e, next: AutonomyLevel) => {
    // Mirror the level the daemon actually took: full-auto without a phone-signed consent is refused there, and the
    // local copy must not pretend otherwise.
    const result = session?.agentd.setLevel(next)
    level = result ? result.level : level
  })

  // The approval cards still awaiting a phone signature (same data the HTTP daemon serves at GET /pending). The
  // renderer shows these in the up-next queue; offline/smoke this is empty and the seeded demo queue stands in.
  ipcMain.handle('dool2:pending', () => session?.agentd.pending() ?? [])

  ipcMain.handle('dool2:watch-browser', async (_e, on: boolean) => {
    if (!win) return
    if (on) await startMirror(win)
    else {
      await stopMirror()
      if (!win.isDestroyed()) win.webContents.send('dool2:browser-frame', null)
    }
  })

  // The review-pending learned site-skill drafts + library KPIs. Same data the HTTP daemon serves at GET /drafts;
  // here we read the in-process daemon directly (agentd.drafts()/coverage()). The smoke run has no live recording
  // (fake bridges), so it serves demo drafts instead, to screenshot the panel with real-looking content.
  ipcMain.handle('dool2:drafts', () => {
    if (SMOKE) return demoDraftsSnapshot()
    return {
      drafts: session?.agentd.drafts() ?? [],
      coverage: session?.agentd.coverage() ?? { covered: 0, total: 0, clickFreeRatio: 0 },
    }
  })

  // Cards to the person (ADR 0063): the same answer the HTTP daemon's POST /answer and the phone's relay take.
  ipcMain.handle('dool2:answer', (_e, id: string, answers: unknown) => {
    if (SMOKE) return { ok: true }
    if (!session) return { ok: false, reason: 'no-session' }
    return session.agentd.answer(String(id), (Array.isArray(answers) ? answers : []) as never)
  })
  // What Dool2 knows (ADR 0061): the same ledger the `memory` tool uses. The smoke run shows demo lines.
  let smokeMemory = SMOKE ? demoMemory(uiLang()) : []
  ipcMain.handle('dool2:memory', () => (SMOKE ? smokeMemory : (session?.agentd.memory() ?? [])))
  ipcMain.handle('dool2:forget-memory', (_e, id: string) => {
    if (SMOKE) {
      smokeMemory = smokeMemory.filter((e) => e.id !== id)
      return true
    }
    return session?.agentd.forget(String(id)) ?? false
  })
  // Approve / discard a draft: an approved draft is written as the person's own skill (<data>/skills/local) and the
  // library reloads, so it helps from the next message; a discarded one is dropped. The smoke run has demo drafts only.
  ipcMain.handle('dool2:approve-draft', (_e, id: string) => {
    if (SMOKE || !session) return { ok: true, wired: false }
    const result = session.agentd.approveDraft(String(id))
    return { ...result, wired: true }
  })
  ipcMain.handle('dool2:discard-draft', (_e, id: string) => {
    if (SMOKE || !session) return { ok: true, wired: false }
    return { ok: session.agentd.discardDraft(String(id)), wired: true }
  })
}

/** Smoke screenshot: wait for the window to paint the seeded chat view (the full 3-column screen), capture it, quit.
 *  No network. The seeded thread + Now tasks + Dool2's-screen card come from the renderer's demo seed (locales/seed.ts),
 *  so the screenshot matches docs/design/screens/pc-light.png. The live demo brain stays reachable by typing. */
async function smoke(w: BrowserWindow): Promise<void> {
  const ready = await new Promise<string>((resolve) => {
    ipcMain.once('dool2:ready', (_e, summary: string) => resolve(String(summary)))
    setTimeout(() => resolve('timeout'), 20_000)
  })
  if (SMOKE_VIEW === 'handoff') smokeHandoff(w)
  // The forget sheet open, for the lost-phone recovery screenshot (ADR 0065).
  if (SMOKE_VIEW === 'forget') {
    await new Promise((r) => setTimeout(r, 500))
    await w.webContents.executeJavaScript("document.querySelector('.forget-open')?.click()")
    await new Promise((r) => setTimeout(r, 300))
    await w.webContents.executeJavaScript(
      "document.querySelector('.recovery')?.scrollIntoView({ block: 'start' })",
    )
  }
  // The big stop's line in the chat (ADR 0064), with a sample of what it stopped.
  if (SMOKE_VIEW === 'stop')
    w.webContents.send('dool2:stopped', { turn: true, approvals: 1, handoffs: 1, requests: 0, tasks: 2 })
  // The ask view shows a demo card with each kind (ADR 0063) at the end of the chat.
  if (SMOKE_VIEW === 'ask') w.webContents.send('dool2:event', { type: 'ask', card: demoAskCard(uiLang()) })
  // Let the fonts, character images and seeded DOM settle before capturing.
  await new Promise((r) => setTimeout(r, 800))
  const out = process.env.DOOL2_SMOKE_OUT ?? join(here, '..', 'out')
  await mkdir(out, { recursive: true })
  const img = await w.webContents.capturePage()
  const name =
    SMOKE_VIEW === 'me'
      ? 'smoke-pair.png'
      : ['handoff', 'memory', 'stop', 'forget', 'ask'].includes(SMOKE_VIEW)
        ? `smoke-${SMOKE_VIEW}.png`
        : 'smoke.png'
  await writeFile(join(out, name), img.toPNG())
  console.log(`DOOL2_SMOKE ${ready}`)
  await session?.close()
  app.exit(ready === 'timeout' ? 1 : 0)
}

app.whenReady().then(async () => {
  app.setName(mainText(uiLang()).appName)
  if (SMOKE) {
    // The canonical smoke is the light view, to compare against docs/design/screens/pc-light.png. Override with
    // DOOL2_SMOKE_THEME=dark for the dark capture.
    const theme = process.env.DOOL2_SMOKE_THEME ?? 'light'
    if (theme === 'dark' || theme === 'light') nativeTheme.themeSource = theme
  }
  if (!SMOKE) {
    try {
      store = await openDaemonStore(join(dataDir(), 'daemon'))
    } catch (err) {
      console.error(
        '[store] could not open the daemon store; nothing will be saved:',
        err instanceof Error ? err.message : err,
      )
    }
  }
  // The AI: the person's saved choice while it is ready, else Claude Code when installed and signed in, else the demo.
  // The smoke run always uses the scripted demo.
  let brain = demoBrain()
  let realBrain = (): boolean => false
  if (!SMOKE) {
    brains = new BrainSettings({
      dataDir: dataDir(),
      sealer: {
        available: () => safeStorage.isEncryptionAvailable(),
        seal: (plain) => safeStorage.encryptString(plain).toString('base64'),
        open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
      },
    })
    const switchable = await brains.start()
    brain = switchable
    realBrain = () => switchable.real
  }
  session = createSession({
    brain,
    finishCheck: realBrain,
    builtinBrowser: BUILTIN_BROWSER,
    dataDir: dataDir(),
    level,
    ...(store ? { store } : {}),
    ...(SMOKE ? {} : { appVersion: app.getVersion() }),
  })
  registerIpc()
  registerHandoffIpc()
  registerStop()
  registerForgetPhone()
  await startRelayIfConfigured()
  win = await createWindow()
  startProactive()
  // The app opened: start the AI now, so the first message skips its start (ADR 0073).
  if (!SMOKE) void session.agentd.prewarm()

  if (SMOKE) await smoke(win)
})

app.on('will-quit', () => globalShortcut.unregisterAll())

/**
 * The proactive check and routines (ADR 0069): hidden sessions over the same daemon. Only something worth telling
 * reaches the chat (a session with nothing to say answers NO_REPORT). Off in the smoke run.
 */
let proactive: ProactiveRunner | undefined
function startProactive(): void {
  if (SMOKE || !session) return
  const agentd = session.agentd
  proactive = new ProactiveRunner({
    memory: agentd.memoryLedger,
    routines: store?.routineStore() ?? new InMemoryRoutineStore(),
    run: hiddenRunner(agentd),
    checkOn: () => store?.proactiveCheckOn() ?? true,
    // To the desktop chat, the person's phone over the relay (ADR 0075) and the phone's feed (ADR 0081).
    notify: tellNote,
  })
  proactive.start()
  // The `routines` hand of the code tool works on the same routines as the schedule screen (ADR 0074).
  agentd.useRoutines(proactive)
}

app.on('window-all-closed', () => {
  proactive?.stop()
  relayBridge?.close()
  void stopMirror().finally(() =>
    session?.close().finally(() => {
      store?.close()
      app.quit()
    }),
  )
})
