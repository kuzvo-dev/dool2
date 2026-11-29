// The smallest bridge exposed to the window (renderer). No Node features pass through — only these typed channels.
// Everything the chat does (send a message, set the autonomy level, watch the hidden browser) goes through here to
// the main process, which owns the in-process daemon.
import electron = require('electron')

const { contextBridge, ipcRenderer } = electron

contextBridge.exposeInMainWorld('dool2', {
  /** Window config read once at start: UI language, current level, whether this is a smoke run, and which tab the
   *  smoke run should open (empty = chat). */
  config: (): Promise<{
    lang: 'ko' | 'en'
    level: 'ask' | 'auto' | 'full'
    smoke: boolean
    view: string
  }> => ipcRenderer.invoke('dool2:config'),
  /** The pairing state: the QR the phone scans (encodes relay + room + daemon key + code; never the loopback token),
   *  the 6-digit code as a fallback, and whether a phone has paired (daemon pair state). */
  pairing: (): Promise<{
    code: string
    paired: boolean
    qrSvg?: string
    offerUrl?: string
    /** The second QR, read by the already-installed phone app (v1-compat pairing). */
    legacyQrSvg?: string
    /** The recovery code to show once after the first pairing (ADR 0065), until the person says it is kept. */
    recoveryCode?: string
    /** Whether this PC can check the OS user (Touch ID) for "forget this phone". */
    osCheck?: boolean
  }> => ipcRenderer.invoke('dool2:pairing'),
  /** The person kept the recovery code: stop showing it. */
  recoveryCodeKept: (): Promise<void> => ipcRenderer.invoke('dool2:recovery-code-kept'),
  /** Forget the paired phone (lost-phone recovery, ADR 0065). Local only; `code` when not using the OS check. */
  forgetPhone: (code?: string): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('dool2:forget-phone', code),
  /** Send a user message. Resolves when the turn ends; events stream in through onEvent meanwhile. */
  send: (text: string): Promise<void> => ipcRenderer.invoke('dool2:send', text),
  /** The person started typing: start the AI ahead of the message (ADR 0073). */
  typing: (): Promise<void> => ipcRenderer.invoke('dool2:typing'),
  /** Change the autonomy level (ADR 0047). */
  setLevel: (level: 'ask' | 'auto' | 'full'): Promise<void> => ipcRenderer.invoke('dool2:set-level', level),
  /** Turn the hidden-browser mirror on or off. Off by default: the browser stays invisible. */
  watchBrowser: (on: boolean): Promise<void> => ipcRenderer.invoke('dool2:watch-browser', on),
  /** The approval cards still awaiting a phone signature (the daemon's GET /pending): the up-next queue. */
  pending: (): Promise<unknown> => ipcRenderer.invoke('dool2:pending'),
  /** The review-pending learned site-skill drafts + the library coverage KPIs (the daemon's GET /drafts). */
  drafts: (): Promise<unknown> => ipcRenderer.invoke('dool2:drafts'),
  /** Approve a draft so it becomes an active local skill. */
  approveDraft: (id: string): Promise<unknown> => ipcRenderer.invoke('dool2:approve-draft', id),
  /** Discard a draft. */
  discardDraft: (id: string): Promise<unknown> => ipcRenderer.invoke('dool2:discard-draft', id),
  /** Show a tab handed to the person live in the pane (on) or stop (off) — "show on this PC" (ADR 0056). */
  handoffShow: (tabId: number, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('dool2:handoff-show', tabId, on),
  /** The person's click / typing / key / scroll on the handed-over tab shown in the pane. */
  handoffInput: (tabId: number, input: unknown): Promise<unknown> =>
    ipcRenderer.invoke('dool2:handoff-input', tabId, input),
  /** Done: give the tab back to Dool2 so its turn continues. */
  handoffDone: (tabId: number): Promise<boolean> => ipcRenderer.invoke('dool2:handoff-done', tabId),
  /** A hand-off started, the person took it, or it ended (from any turn: the PC chat or the phone). */
  onHandoff: (cb: (change: unknown) => void): void => {
    ipcRenderer.on('dool2:handoff', (_e, change) => cb(change))
  },
  /** Answer a card Dool2 put to the person (ADR 0063); the waiting turn goes on. */
  answer: (id: string, answers: unknown[]): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('dool2:answer', id, answers),
  /** What Dool2 knows (ADR 0061): every ledger line (the daemon's GET /memory). */
  memory: (): Promise<unknown> => ipcRenderer.invoke('dool2:memory'),
  /** Delete one line (the daemon's DELETE /memory/<id>). */
  forgetMemory: (id: string): Promise<boolean> => ipcRenderer.invoke('dool2:forget-memory', id),
  /** The big stop (ADR 0064): stop everything Dool2 is doing; resolves to what was stopped. */
  stop: (): Promise<unknown> => ipcRenderer.invoke('dool2:stop'),
  /** A big stop happened (from this PC or the phone), with what it stopped. */
  onStopped: (cb: (summary: unknown) => void): void => {
    ipcRenderer.on('dool2:stopped', (_e, summary) => cb(summary))
  },
  /** The AI choices on this computer (installed, signed in, key saved) and which one runs. Never a key. */
  brains: (): Promise<unknown> => ipcRenderer.invoke('dool2:brains'),
  /** Pick the AI (and, for the API path, save a new key). Applies from the next message. */
  setBrain: (choice: string, apiKey?: string): Promise<unknown> =>
    ipcRenderer.invoke('dool2:set-brain', choice, apiKey),
  /** Each daemon event during a turn (already safe to show; the renderer maps it to a line). */
  onEvent: (cb: (event: unknown) => void): void => {
    ipcRenderer.on('dool2:event', (_e, event) => cb(event))
  },
  /** A frame (data: URL) of the hidden browser, while watching is on. */
  onBrowserFrame: (cb: (dataUrl: string | null) => void): void => {
    ipcRenderer.on('dool2:browser-frame', (_e, dataUrl) => cb(dataUrl))
  },
  /** The smoke run injects the canned user message through this, so the transcript is deterministic. */
  onUserMessage: (cb: (text: string) => void): void => {
    ipcRenderer.on('dool2:user-message', (_e, text) => cb(text))
  },
  /** Tell the main process the window is painted (used by the smoke screenshot to know when to capture). */
  ready: (summary: string): void => ipcRenderer.send('dool2:ready', summary),
})
