// The phone app's state machine, with no DOM and no copy — the renderer subscribes and draws, the tests drive it
// directly. It closes the human-in-the-loop safety loop from the phone's side (ADR 0043, 0047):
//
//   connect()  → pairDevice over DaemonHttpClient (POST /pair). Only the device PUBLIC key goes on the wire; the
//                private key stays in the keystore seam. On success the phone is paired and starts polling.
//   refresh()  → GET /pending for the cards awaiting a signature; the first becomes the sheet the user sees.
//   approve()  → sign the card's envelope hash with the device key and POST /approve. The daemon verifies and resumes
//                the one action on the PC. The signature + the stored public key are all that cross the wire.
//   reject()   → dismiss the card WITHOUT signing (nothing is sent; the action does not run).
//   handOff()  → the user will do this one themselves on the PC; dismiss without signing.
//
// A tab Dool2 handed to the person (ADR 0056) — a CAPTCHA or an identity check — shows as a "do this yourself" card;
// openHandoff() streams that tab's live frames over the relay, tap/type/key/scroll go into that tab only, and
// finishHandoff() ("Done") gives it back so Dool2's turn continues.
//
// A secret never reaches here: the card carries only public facts and masked display text. The controller holds a
// DaemonHttpClient and a KeyStore; in demo/offline mode there is no client, and a seeded card drives the same screens.

import type { AskAnswer, AskCard } from '@dool2/core'
import type { ApprovalNeeded, KeyStore, RespondResult } from '@dool2/phone'
import { DaemonHttpClient, pairDevice, RelayPhoneClient } from '@dool2/phone'
import type { HandoffInputReq, PairingOffer, PairRpcHandoff, PairRpcStopped } from '@dool2/protocol/pair-rpc'
import type { PendingCard } from './card.js'
import { signPending } from './card.js'

/** The two reads/writes the controller needs from whichever transport it paired over (loopback HTTP or the relay). */
interface PhoneTransport {
  pending(): Promise<ApprovalNeeded[]>
  approve(hash: string, signature: string): Promise<RespondResult>
  /** The cards waiting for the person's answer (ADR 0063). The relay client has them; the loopback client does not. */
  asks?(): Promise<AskCard[]>
  answer?(id: string, answers: AskAnswer[] | 'dismiss'): Promise<RespondResult>
}

/** What the user just did with a card, so the sheet can reflect "Approved" / "Declined" before it closes. */
export type Outcome = 'approved' | 'rejected' | 'handed-off'

/** The remote view of one handed-over tab. `frame` is a data: URL of the latest frame; `ended` once it is over. */
export interface HandoffViewState {
  tabId: number
  reason: string
  frame?: string
  ended?: boolean
}

/** The relay calls the hand-off screens need (RelayPhoneClient satisfies it; tests pass a fake). */
export interface HandoffTransport {
  handoffs(): Promise<PairRpcHandoff[]>
  watchHandoff(
    tabId: number,
    onFrame: (f: { tabId: number; data?: string; end?: true }) => void,
  ): Promise<() => Promise<void>>
  handoffInput(tabId: number, input: HandoffInputReq['input']): Promise<RespondResult>
  handoffDone(tabId: number): Promise<RespondResult>
  /** The big stop (ADR 0064). */
  stop?(): Promise<PairRpcStopped>
}

export interface PhoneState {
  /** demo = seeded card, no daemon; live = paired to a daemon over HTTP. */
  mode: 'demo' | 'live'
  connected: boolean
  busy: boolean
  deviceId?: string
  /** The card shown in the bottom sheet, or undefined when idle (home screen). */
  card?: PendingCard
  outcome?: Outcome
  /** A card Dool2 put to the person (ADR 0063): questions, scope permissions, drafts to confirm. */
  ask?: AskCard
  /** The ask card was answered (shown briefly before it closes). */
  answered?: boolean
  error?: string
  /** A tab Dool2 handed to the person now (the first one), shown as a "do this yourself" card. */
  handoff?: PairRpcHandoff
  /** The open remote view of a handed-over tab. */
  viewing?: HandoffViewState
  /** What the last big stop stopped (shown as one line until the next change). */
  stopped?: PairRpcStopped
}

export interface ConnectInput {
  baseUrl: string
  token: string
  label?: string
  deviceId?: string
}

export interface ControllerDeps {
  keystore: KeyStore
  /** fetch seam for the DaemonHttpClient (tests inject one; the browser uses the global). */
  fetch?: typeof fetch
  /** A seeded card for demo/offline mode, shown with no daemon. */
  demoCard?: PendingCard
}

type Listener = (state: PhoneState) => void

export class PhoneController {
  #state: PhoneState
  readonly #keystore: KeyStore
  readonly #fetch: typeof fetch | undefined
  #demoCard: PendingCard | undefined
  #client: PhoneTransport | undefined
  #handoffs: HandoffTransport | undefined
  #stopWatch: (() => Promise<void>) | undefined
  readonly #listeners = new Set<Listener>()

  constructor(deps: ControllerDeps) {
    this.#keystore = deps.keystore
    this.#fetch = deps.fetch
    this.#demoCard = deps.demoCard
    this.#state = { mode: 'demo', connected: false, busy: false }
  }

  /** Seed (or replace) the offline demo card. Built asynchronously (its hash is a WebCrypto digest), so it is set
   *  after construction rather than passed in. */
  setDemoCard(card: PendingCard): void {
    this.#demoCard = card
  }

  get state(): PhoneState {
    return this.#state
  }

  subscribe(fn: Listener): () => void {
    this.#listeners.add(fn)
    fn(this.#state)
    return () => this.#listeners.delete(fn)
  }

  #set(patch: Partial<PhoneState>): void {
    this.#state = { ...this.#state, ...patch }
    for (const fn of this.#listeners) fn(this.#state)
  }

  /** Show the seeded demo card over the home screen (offline mode; also what the smoke screenshot captures). */
  showDemo(): void {
    this.#set({ mode: 'demo', connected: false, card: this.#demoCard, outcome: undefined, error: undefined })
  }

  /** Pair with the PC: register the device PUBLIC key over POST /pair. The private key never leaves the keystore. */
  async connect(input: ConnectInput): Promise<boolean> {
    this.#set({ busy: true, error: undefined })
    const client = new DaemonHttpClient({
      baseUrl: input.baseUrl,
      token: input.token,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      ...(this.#fetch !== undefined ? { fetch: this.#fetch } : {}),
    })
    const result = await pairDevice(client, this.#keystore, {
      deviceId: client.deviceId,
      ...(input.label !== undefined ? { label: input.label } : {}),
    })
    if (!result.response.ok) {
      this.#set({ busy: false, connected: false, error: result.response.reason ?? 'pair-failed' })
      return false
    }
    this.#client = client
    this.#set({ mode: 'live', connected: true, busy: false, deviceId: client.deviceId, card: undefined })
    return true
  }

  /**
   * Pair with the PC OVER THE RELAY, using an offer scanned from the desktop QR (relay + room + daemon key + code).
   * The phone joins the relay room, sends only its PUBLIC key with the pairing code, and is handed a scoped token.
   * Nothing loopback is touched; this is the path a real phone on another network takes.
   */
  async connectRelay(offer: PairingOffer, label?: string): Promise<boolean> {
    this.#set({ busy: true, error: undefined })
    const client = new RelayPhoneClient({ offer, ...(label !== undefined ? { label } : {}) })
    try {
      const result = await pairDevice(client, this.#keystore, {
        deviceId: client.deviceId,
        ...(label !== undefined ? { label } : {}),
      })
      if (!result.response.ok) {
        this.#set({ busy: false, connected: false, error: result.response.reason ?? 'pair-failed' })
        return false
      }
      this.#client = client
      this.#handoffs = client
      this.#set({ mode: 'live', connected: true, busy: false, deviceId: client.deviceId, card: undefined })
      return true
    } catch (err) {
      this.#set({ busy: false, connected: false, error: err instanceof Error ? err.message : 'pair-failed' })
      return false
    }
  }

  /** Poll GET /pending; the first card awaiting a signature becomes the sheet. No-op in demo mode. */
  async refresh(): Promise<void> {
    if (!this.#client) return
    const cards = await this.#client.pending()
    const asks = (await this.#client.asks?.().catch(() => [])) ?? []
    this.#set({ card: cards[0], outcome: undefined, ask: asks[0], answered: undefined })
  }

  /** Show a seeded ask card (offline demo; what the ask smoke screenshot captures). */
  showDemoAsk(card: AskCard): void {
    this.#set({ mode: 'demo', connected: false, card: undefined, ask: card, answered: undefined })
  }

  /** Answer the open ask card; the turn waiting on the PC goes on with it. */
  async answerAsk(answers: AskAnswer[]): Promise<boolean> {
    const ask = this.#state.ask
    if (!ask) return false
    if (!this.#client?.answer) {
      this.#set({ answered: true })
      return true
    }
    this.#set({ busy: true, error: undefined })
    const res = await this.#client.answer(ask.id, answers)
    if (!res.ok) {
      this.#set({ busy: false, error: res.reason ?? 'answer-failed' })
      return false
    }
    this.#set({ busy: false, answered: true })
    return true
  }

  /** Close the ask card (after an answer, or without answering: the PC is told it was dismissed). */
  async closeAsk(): Promise<void> {
    const ask = this.#state.ask
    if (ask && !this.#state.answered) await this.#client?.answer?.(ask.id, 'dismiss').catch(() => undefined)
    this.#set({ ask: undefined, answered: undefined })
  }

  /** Sign the current card with the device key and POST /approve. The daemon verifies and resumes the action. */
  async approve(): Promise<boolean> {
    const card = this.#state.card
    if (!card) return false
    this.#set({ busy: true, error: undefined })
    const signature = await signPending(card, this.#keystore)
    if (!this.#client) {
      // Demo mode: the signature was produced by the real device key, but there is no daemon to post it to.
      this.#set({ busy: false, outcome: 'approved' })
      return true
    }
    const res = await this.#client.approve(card.hash, signature)
    if (!res.ok) {
      this.#set({ busy: false, error: res.reason ?? 'approve-failed' })
      return false
    }
    this.#set({ busy: false, outcome: 'approved' })
    return true
  }

  /** Dismiss the card WITHOUT signing: nothing is sent and the action does not run. */
  reject(): void {
    if (!this.#state.card) return
    this.#set({ outcome: 'rejected' })
  }

  /** Hand-off ("I'll do it myself"): the user will do this one on the PC. Dismiss without signing. */
  handOff(): void {
    if (!this.#state.card) return
    this.#set({ outcome: 'handed-off' })
  }

  /** Use this transport for hand-offs (tests; the relay client is set by connectRelay). */
  setHandoffTransport(t: HandoffTransport): void {
    this.#handoffs = t
  }

  /** Poll the tabs handed to the person; the first becomes the "do this yourself" card. No-op without the relay. */
  async refreshHandoffs(): Promise<void> {
    if (!this.#handoffs) return
    const list = await this.#handoffs.handoffs().catch(() => undefined)
    if (!list) return
    const handoff = list[0]
    const viewing = this.#state.viewing
    // The tab being viewed is no longer handed over (Done on the PC, or the task stopped): the view says so.
    if (viewing && !viewing.ended && !list.some((h) => h.tabId === viewing.tabId))
      this.#set({ handoff, viewing: { ...viewing, ended: true } })
    else this.#set({ handoff })
  }

  /** Open the live view of a handed-over tab: frames arrive over the relay and replace the picture. */
  async openHandoff(tabId: number): Promise<boolean> {
    const h = this.#state.handoff
    const reason = h?.tabId === tabId ? h.reason : ''
    this.#set({ viewing: { tabId, reason }, error: undefined })
    if (!this.#handoffs) return false
    await this.#stopWatch?.()
    try {
      this.#stopWatch = await this.#handoffs.watchHandoff(tabId, (f) => {
        const v = this.#state.viewing
        if (!v || v.tabId !== tabId) return
        if (f.end) this.#set({ viewing: { ...v, ended: true } })
        else if (f.data) this.#set({ viewing: { ...v, frame: `data:image/jpeg;base64,${f.data}` } })
      })
      return true
    } catch (err) {
      this.#set({ error: err instanceof Error ? err.message : 'watch-failed' })
      return false
    }
  }

  /** A tap on the picture, as ratios (0-1) of its width and height. */
  tap(x: number, y: number): Promise<RespondResult> {
    return this.#input({ action: 'tap', x: clamp01(x), y: clamp01(y) })
  }

  typeText(text: string): Promise<RespondResult> {
    return text ? this.#input({ action: 'text', text }) : Promise.resolve({ ok: false, reason: 'empty' })
  }

  key(key: 'Enter' | 'Backspace' | 'Tab'): Promise<RespondResult> {
    return this.#input({ action: 'key', key })
  }

  /** Scroll by one screen (+1 down, -1 up). */
  scroll(dy: 1 | -1): Promise<RespondResult> {
    return this.#input({ action: 'scroll', dy })
  }

  async #input(input: HandoffInputReq['input']): Promise<RespondResult> {
    const v = this.#state.viewing
    if (!v || v.ended || !this.#handoffs) return { ok: false, reason: 'not-viewing' }
    return this.#handoffs.handoffInput(v.tabId, input)
  }

  /** "Done": give the tab back to Dool2 (its turn continues) and close the view. */
  async finishHandoff(): Promise<boolean> {
    const v = this.#state.viewing
    if (!v) return false
    const res = v.ended || !this.#handoffs ? { ok: true } : await this.#handoffs.handoffDone(v.tabId)
    await this.closeHandoff()
    if (this.#state.handoff?.tabId === v.tabId) this.#set({ handoff: undefined })
    return res.ok
  }

  /** Leave the view without finishing (the card stays; the tab stays the person's). */
  async closeHandoff(): Promise<void> {
    const stop = this.#stopWatch
    this.#stopWatch = undefined
    this.#set({ viewing: undefined })
    await stop?.()
  }

  /** Demo/offline: show the remote view of a seeded hand-off with a still picture (the smoke screenshot). */
  showDemoHandoff(handoff: PairRpcHandoff, frame: string): void {
    this.#set({ mode: 'demo', handoff, viewing: { tabId: handoff.tabId, reason: handoff.reason, frame } })
  }

  /**
   * The big stop (ADR 0064): stop everything Dool2 is doing on the PC — the running work, waiting approvals, screens
   * handed over, sheets. The open card and remote view close; the line says what was stopped.
   */
  async stop(): Promise<boolean> {
    if (!this.#handoffs?.stop) return false
    try {
      const stopped = await this.#handoffs.stop()
      await this.closeHandoff()
      this.#set({ stopped, card: undefined, outcome: undefined, handoff: undefined })
      return true
    } catch (err) {
      this.#set({ error: err instanceof Error ? err.message : 'stop-failed' })
      return false
    }
  }

  /** Demo/offline: the connected home right after a big stop (the smoke screenshot). */
  showDemoStopped(stopped: PairRpcStopped): void {
    this.#set({
      mode: 'demo',
      connected: true,
      stopped,
      card: undefined,
      handoff: undefined,
      viewing: undefined,
    })
  }

  /** Close the sheet after an outcome (back to the home screen). */
  dismiss(): void {
    this.#set({ card: undefined, outcome: undefined })
  }
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
}
