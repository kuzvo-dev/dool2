# 0054. The Claude brain keeps one program per conversation segment and takes messages mid-turn

- Status: Accepted
- Date: 2026-11-29
- Related: [0002 official agent programs](0002-official-agent-binaries.md), [0003 Dool2 tools only](0003-dool2-tools-only.md),
  v1's 0035 (resident agent session, on `main`), [0049 hook-based turn loop](0049-hook-based-turn-loop.md) (the run
  handle)

## Context

`@dool2/brain-claude` started a fresh `claude -p` for every round and closed its stdin at once. Every message paid
the program start, the sign-in check and the Dool2 tool server start (v1 measured p50 542 ms before the AI is even
asked), and a message the person sent while Dool2 worked could only ride on the next tool result. v1 already ran one
program per segment (its ADR 0035) and captured the stream-json protocol.

Checked again on the installed CLI (2.1.325, haiku, a stub tool server; lines in `packages/brain-claude/fixtures/`):

- An `initialize` control request is answered once the program is up, before any message (about 320 ms on a Mac).
- A user line written while a tool call runs is read by the model right after that call, and the turn still ends with
  one `result` (`stream-steer.jsonl`). `--replay-user-messages` echoes each line when the CLI takes it.
- An `interrupt` control request ends the running turn within about 0.1 s, and the program takes the next message.

## Decision

1. **A resident program per segment** (`ClaudeSession`, `ResidentClaude`). The first message of a segment starts
   `claude -p --input-format stream-json --replay-user-messages` with the same flags as before (`--tools ""`,
   `--strict-mcp-config`, only `mcp__dool2__*` allowed, the assembled system prompt). Each message goes in as one
   user line; the turn ends at its `result`. The engine still sends the whole transcript; the brain sends only the
   user messages after the last one the program took (matched at the end, since the daemon caps history).
2. **Life rules.**
   - System prompt or model changed within the same conversation: the program starts again with `--resume`.
   - A transcript that does not continue the program's (a new conversation): a fresh program gets the whole
     transcript, as a per-round turn would.
   - Crash between turns, or 30 minutes idle (`RESIDENT_IDLE_MS`): ended; the next message starts it with `--resume`.
   - The program lists a tool that is not a Dool2 tool: ended, the turn fails. It came up without the Dool2 tools:
     started once more.
   - Stop: an `interrupt`; if the turn does not end in 5 s the program is ended. A turn whose reader left early is
     interrupted and its last lines read away, so they never reach the next turn.
   - The brain is busy with another turn: that turn runs per round.
3. **The tool server per program, not per turn** (`SessionMcp`). The CLI attaches its MCP servers at start, so the
   socket lives as long as the program and routes each call to the handler of the turn running now (its own sandbox
   and gate); a call between turns is refused. Every program start opens a new private 0700 folder, socket and 0600
   token file; the old ones are removed when the program ends.
4. **Steering.** `RunHandle.takeSteering(deliver)` lets the turn loop hand a mid-turn message to the brain, which
   writes it as a user line; the model reads it at its next step. A line the CLI has not echoed by the `result` runs
   as one more turn, which the same Dool2 turn reads to its end. When the brain cannot take it, the loop keeps its own
   path (the next tool result, 0049).
5. **Measured in the event stream.** A new `TurnEvent` kind `metric` carries `ready` (program start → ready),
   `request` (message → the program's model request) and `first_token` (message → first streamed block), with
   `mode` `resident` or `per_round` and `warm`. The per-round mode measures the same from its spawn.
6. **Fallback.** `resident: false` (and `DOOL2_CLAUDE_RESIDENT=0` in the daemon) goes back to a program per round.

## Why

- Through `createClaudeBrain` on the real CLI and the real socket tool server (haiku): the first message of a segment
  had `ready` 545 ms and `request` 573 ms; the next message on the running program had `request` 7 ms (target
  under 100 ms). A per-round turn had `request` 332 ms on every message. `first_token` adds the model's own latency
  (about 1 s) in both modes.
- The CLI is still the official one, unmodified, signed in by the user. Only its input format changes; the answer to
  `initialize` is read for its arrival only, never for its account fields.
- Security stays as it was: the same flags, the program's tool list checked, every call through the turn's gate, a
  fresh token per program.
- Other options: a program per conversation id from the daemon (needs a new field through the engine; the transcript
  already says it), or keeping the token across restarts (simpler, but a crashed program's token would outlive it).

## Consequences

- One idle program holds about 200 MB for up to 30 minutes.
- A skill matched for one message changes the system prompt and so restarts the program (with `--resume`). Pinning the
  segment's instructions (as v1's 0032 did) would keep it warm.
- The user's own Claude Code settings (hooks, plugins) still load in the program, as they did per round.
- A CLI update could change the echo or the control requests; the session tests replay captured lines, and the
  fallback flag goes back to one program per round without a release.
