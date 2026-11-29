// The handle a caller holds on a running turn (ADR 0049). The daemon keeps one per running turn so a message the
// person sends while Dool2 works reaches the turn instead of waiting in a queue:
//   - steer(text):    the person said something while the turn runs. The loop injects it at the next safe point —
//                     between brain rounds, or appended to the next tool result for a brain that runs its own tool
//                     loop (the subscription CLIs) — so the work changes course mid-turn.
//   - followUp(text): run this once the current work would otherwise finish (a queued next request in the same turn).
//   - abort():        stop the turn now. The running brain call is cancelled and the turn ends as `aborted`.
// The controller is plain state: the loop drains it through the getSteeringMessages / getFollowUpMessages hooks.

export class RunController {
  readonly #steering: string[] = []
  readonly #followUps: string[] = []
  readonly #abort = new AbortController()
  #finished = false
  #sink: ((text: string) => boolean) | undefined

  /** Inject a message mid-turn. Returns false when the turn already finished (the caller should start a new turn). */
  steer(text: string): boolean {
    if (this.#finished || this.#abort.signal.aborted) return false
    const t = text.trim()
    if (t && !this.#sink?.(t)) this.#steering.push(t)
    return true
  }

  /**
   * While set, a steering message goes to `sink` at once (a brain that hands it to its running program, ADR 0054);
   * a message the sink refuses is queued as usual. Setting a sink hands it what is already queued.
   */
  setSink(sink: ((text: string) => boolean) | undefined): void {
    this.#sink = sink
    if (!sink) return
    const queued = this.#steering.splice(0)
    for (const t of queued) if (!sink(t)) this.#steering.push(t)
  }

  /** Queue a message to run after the current work, inside the same turn. False when the turn already finished. */
  followUp(text: string): boolean {
    if (this.#finished || this.#abort.signal.aborted) return false
    const t = text.trim()
    if (t) this.#followUps.push(t)
    return true
  }

  /** Stop the turn. Idempotent. */
  abort(): void {
    this.#abort.abort()
  }

  get signal(): AbortSignal {
    return this.#abort.signal
  }

  get aborted(): boolean {
    return this.#abort.signal.aborted
  }

  /** Whether the turn this controller belongs to has ended. */
  get finished(): boolean {
    return this.#finished
  }

  /** Whether a steering message is waiting to be injected. */
  get hasSteering(): boolean {
    return this.#steering.length > 0
  }

  /** Take every waiting steering message (oldest first). */
  drainSteering(): string[] {
    return this.#steering.splice(0)
  }

  /** Take every waiting follow-up message (oldest first). */
  drainFollowUps(): string[] {
    return this.#followUps.splice(0)
  }

  /** Called by the loop when the turn ends; later steer/followUp calls return false. */
  finish(): void {
    this.#finished = true
  }
}
