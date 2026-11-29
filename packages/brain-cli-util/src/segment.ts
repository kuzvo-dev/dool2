// Which messages a resident program has not seen yet (ADR 0054). Shared by the resident Claude and Codex brains: the
// engine sends the whole transcript every round, and a resident program already holds the conversation, so only the
// user messages after the last one it took go in. The daemon caps history to the latest messages, so the match looks
// at the end of what the program took, not the start.

/** How far back the last message the program took may sit (steering lines the daemon's history may not carry). */
const MATCH_WINDOW = 4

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
