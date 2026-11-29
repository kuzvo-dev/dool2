// The resident mode of the Claude brain (ADR 0054): one ClaudeSession per conversation segment.
//
// The engine sends the whole transcript every round (history + the new message), as for a stateless brain. The
// resident program already holds the conversation, so only what it has not seen goes in: the user messages after
// the last one it took. Whether a round continues the program's segment is read from the transcript itself:
//   - same system prompt and model, and the user message right before the new ones is the last one the program took
//     (the daemon caps history to the latest messages, so the check looks at the end, not the start) → continue;
//   - same conversation but the system prompt or model changed → the program starts again with `--resume`, so the
//     conversation goes on under the new flags;
//   - anything else (a new conversation, a history that does not end where the program stopped) → a new segment: the
//     program is ended and a fresh one gets the whole transcript, as a per-round turn would.
// A program that crashed or sat idle is started again on the next message with `--resume`.

import { createHash } from 'node:crypto'
import {
  claudeMcpArgs,
  defaultMcpConnector,
  defaultSpawnStream,
  neutralCwd,
  renderTranscript,
  SessionMcp,
} from '@dool2/brain-cli-util'
import type { RunHandle, TurnEvent, TurnInput } from '@dool2/core'
import { buildClaudeArgs } from './args.js'
import { ClaudeSession } from './session.js'
import type { ClaudeBrainOptions, ClaudeForkPoint } from './types.js'

/** How far back the last message the program took may sit (steering lines the daemon's history may not carry). */
const MATCH_WINDOW = 4

/** What a program was started with: a change means a restart (`--resume` within the same conversation). */
function flagsKey(input: TurnInput, opts: ClaudeBrainOptions): string {
  return createHash('sha256')
    .update(JSON.stringify([input.system, opts.model ?? '']))
    .digest('hex')
}

/**
 * Which user messages of `users` the program has not seen, given the ones it took (`seen`, oldest first). Undefined
 * when `users` does not continue `seen` (a new segment).
 */
export function unseenMessages(seen: string[], users: string[]): string[] | undefined {
  if (seen.length === 0 || users.length < 2) return undefined
  const recent = seen.slice(-MATCH_WINDOW)
  // The latest message of `users` (other than the newest) that the program took; everything after it is new.
  for (let i = users.length - 2; i >= 0; i--) {
    if (!recent.includes(users[i] as string)) continue
    const fresh = users.slice(i + 1)
    return fresh.length > 0 ? fresh : undefined
  }
  return undefined
}

export class ResidentClaude {
  readonly #session: ClaudeSession
  #key: string | undefined
  #seen: string[] = []
  #argsInput: TurnInput | undefined
  /** A fork not taken yet (the first run continues it), and the session id the first program forks from. */
  #fork: ClaudeForkPoint | undefined
  #forkFrom: string | undefined
  /** The program was started ahead of the first message (prewarm) and has taken nothing yet. */
  #fresh = false

  constructor(
    bin: string,
    private readonly opts: ClaudeBrainOptions,
  ) {
    this.#fork = opts.forkFrom
    const connector = opts.mcpConnector || defaultMcpConnector
    this.#session = new ClaudeSession({
      bin,
      cwd: opts.cwd ?? neutralCwd(),
      spawn: opts.spawnStream ?? defaultSpawnStream,
      mcp: new SessionMcp(connector),
      ...(opts.idleMs !== undefined ? { idleMs: opts.idleMs } : {}),
      ...(opts.now ? { now: opts.now } : {}),
      args: (binding, resumeId) => [
        ...buildClaudeArgs(this.#argsInput ?? { system: '', messages: [] }, opts),
        // Echo each stdin line back when the CLI takes it, so a mid-turn message is known to be read (session.ts).
        '--replay-user-messages',
        ...(resumeId ? ['--resume', resumeId] : []),
        // A sub-agent's copy: a new CLI session from the parent's, which the parent keeps (ADR 0072).
        ...(resumeId && resumeId === this.#forkFrom ? ['--fork-session'] : []),
        ...(binding ? claudeMcpArgs(binding) : []),
      ],
    })
  }

  get busy(): boolean {
    return this.#session.busy
  }

  /** Where this program's conversation stands, for a sub-agent's fork. Undefined before its first session id. */
  forkPoint(): ClaudeForkPoint | undefined {
    const sessionId = this.#session.sessionId
    return sessionId ? { sessionId, seen: [...this.#seen] } : undefined
  }

  /**
   * Start the program before the message comes (ADR 0073). In a conversation it already holds, the program starts
   * again under the last flags with `--resume`; with none, it starts fresh under `system` and the first message of
   * any conversation with the same flags goes into it without a restart.
   */
  async prewarm(system: string): Promise<void> {
    if (this.#session.busy || this.#session.alive) return
    if (this.#seen.length === 0) {
      const input: TurnInput = { system, messages: [] }
      this.#argsInput = input
      this.#key = flagsKey(input, this.opts)
      this.#session.sessionId = undefined
      this.#fresh = true
    }
    await this.#session.start()
  }

  async *run(input: TurnInput, handle: RunHandle): AsyncGenerator<TurnEvent> {
    const fresh = this.#fresh
    this.#fresh = false
    const users = input.messages.filter((m) => m.role === 'user').map((m) => m.content)
    const key = flagsKey(input, this.opts)
    const fork = this.#fork
    if (fork) {
      // The first run of a fork: continue the parent's conversation as a copy (same flags, so no restart).
      this.#fork = undefined
      this.#forkFrom = fork.sessionId
      this.#session.sessionId = fork.sessionId
      this.#seen = [...fork.seen]
      this.#key = key
    }
    const unseen = unseenMessages(this.#seen, users)
    let text: string
    if (unseen) {
      text = unseen.join('\n\n')
      if (key !== this.#key) {
        // Same conversation, new flags: start again under them and continue the same CLI session.
        await this.#session.stop()
      }
    } else {
      // A new segment: a fresh program that has not seen this conversation gets all of it. One started ahead under the
      // same flags is such a program already.
      if (!(fresh && key === this.#key && this.#session.alive)) {
        await this.#session.stop()
        this.#session.sessionId = undefined
      }
      this.#seen = []
      text = input.messages.length === 1 ? (input.messages[0]?.content ?? '') : renderTranscript(input)
    }
    this.#key = key
    this.#argsInput = input
    this.#seen.push(...(unseen ?? users))

    const deliver = (msg: string): boolean => {
      if (!this.#session.steer(msg)) return false
      this.#seen.push(msg)
      return true
    }
    handle.takeSteering?.(deliver)
    try {
      yield* this.#session.send({
        text,
        ...(handle.tools ? { tools: handle.tools } : {}),
        ...(handle.signal ? { signal: handle.signal } : {}),
      })
    } finally {
      handle.takeSteering?.(undefined)
    }
  }

  close(): Promise<void> {
    return this.#session.close()
  }
}
