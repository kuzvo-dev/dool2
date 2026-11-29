// The resident mode of the Codex brain: one CodexSession (one `codex app-server` and one thread) per conversation
// segment, the same segment rules as the resident Claude brain (ADR 0054):
//   - same system prompt, and the user message right before the new ones is the last one the thread took → continue:
//     only the new messages go in, as one `turn/start`;
//   - same conversation but the system prompt changed → the program starts again and resumes the thread with the new
//     developer instructions (`thread/resume`);
//   - anything else → a new segment: a fresh thread gets the whole transcript.
// The model is not part of the key: Codex takes a model per turn (`turn/start`), so a side job on the small model does
// not restart anything. A program that crashed or sat idle is started again on the next message with `thread/resume`.

import { createHash } from 'node:crypto'
import {
  defaultMcpConnector,
  defaultSpawnStream,
  neutralCwd,
  renderTranscript,
  SessionMcp,
  unseenMessages,
} from '@dool2/brain-cli-util'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { buildCodexAppServerArgs } from './args.js'
import { defaultViolationLog } from './parse.js'
import { CodexSession } from './session.js'
import type { CodexBrainOptions, CodexForkPoint } from './types.js'

const keyOf = (system: string): string => createHash('sha256').update(system).digest('hex')

export class ResidentCodex {
  readonly #session: CodexSession
  #key: string | undefined
  #system = ''
  #seen: string[] = []
  #fork: CodexForkPoint | undefined
  /** The program was started ahead of the first message (prewarm) and has taken nothing yet. */
  #fresh = false

  constructor(bin: string, opts: CodexBrainOptions) {
    this.#fork = opts.forkFrom
    const connector = opts.mcpConnector || defaultMcpConnector
    this.#session = new CodexSession({
      bin,
      cwd: opts.cwd ?? neutralCwd(),
      spawn: opts.spawnStream ?? defaultSpawnStream,
      mcp: new SessionMcp(connector),
      args: (binding) => buildCodexAppServerArgs(opts, binding),
      thread: () => ({
        developerInstructions: this.#system,
        ...(opts.model ? { model: opts.model } : {}),
      }),
      ...(opts.threadConfig ? { threadConfig: opts.threadConfig } : {}),
      ...(opts.checkThread ? { checkThread: opts.checkThread } : {}),
      onPolicyViolation: opts.onPolicyViolation ?? defaultViolationLog,
      ...(opts.idleMs !== undefined ? { idleMs: opts.idleMs } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    })
  }

  get busy(): boolean {
    return this.#session.busy
  }

  /** Where this thread stands, for a sub-agent's fork. Undefined before its thread exists. */
  forkPoint(): CodexForkPoint | undefined {
    const threadId = this.#session.threadId
    return threadId ? { threadId, seen: [...this.#seen] } : undefined
  }

  /**
   * Start the program and thread before the message comes (ADR 0073). With a conversation it holds, the program starts
   * again and resumes the thread; with none, a fresh thread under `system` takes the first message of any
   * conversation with the same system prompt without a restart.
   */
  async prewarm(system: string): Promise<void> {
    if (this.#session.busy || this.#session.alive) return
    if (this.#seen.length === 0) {
      this.#system = system
      this.#key = keyOf(system)
      this.#session.threadId = undefined
      this.#fresh = true
    }
    await this.#session.start()
  }

  async *run(input: TurnInput, handle: RunHandle): AsyncGenerator<TurnEvent> {
    const fresh = this.#fresh
    this.#fresh = false
    const users = input.messages.filter((m) => m.role === 'user').map((m) => m.content)
    const key = keyOf(input.system)
    const fork = this.#fork
    if (fork) {
      // The first run of a fork: continue a copy of the parent's thread (ADR 0076).
      this.#fork = undefined
      this.#session.forkFrom(fork.threadId)
      this.#seen = [...fork.seen]
      this.#key = key
      this.#system = input.system
    }
    const unseen = unseenMessages(this.#seen, users)
    let text: string
    if (unseen) {
      text = unseen.join('\n\n')
      // Same conversation, new system prompt: start again and resume the thread under it.
      if (key !== this.#key) await this.#session.stop()
    } else {
      // A new segment: a fresh thread that has not seen this conversation gets all of it. One started ahead under the
      // same system prompt is such a thread already.
      if (!(fresh && key === this.#key && this.#session.alive)) {
        await this.#session.stop()
        this.#session.threadId = undefined
      }
      this.#seen = []
      text = input.messages.length === 1 ? (input.messages[0]?.content ?? '') : renderTranscript(input)
    }
    this.#key = key
    this.#system = input.system
    this.#seen.push(...(unseen ?? users))

    const deliver = (msg: string): boolean => {
      if (!this.#session.steer(msg)) return false
      this.#seen.push(msg)
      return true
    }
    handle.takeSteering?.(deliver)
    try {
      const images = input.messages.flatMap((m) => (m.role === 'user' && m.images ? m.images : []))
      yield* this.#session.send({
        text,
        ...(images.length ? { images } : {}),
        ...(handle.tools ? { tools: handle.tools } : {}),
        ...(handle.signal ? { signal: handle.signal } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
      })
    } finally {
      handle.takeSteering?.(undefined)
    }
  }

  close(): Promise<void> {
    return this.#session.close()
  }
}
