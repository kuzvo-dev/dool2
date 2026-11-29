# Codex fixtures

Each file says where it comes from. None is a capture of a paid run with a real model.

## `codex app-server` (the resident brain, `src/session.test.ts`)

Recorded from codex-cli 0.172.0 `app-server` over stdio, against a **local stand-in for the model** (a small HTTP
server answering the Responses API with scripted replies) and an empty `CODEX_HOME`: no real model call and no
sign-in. Each line is `{dir: 'out' | 'in', ms, ...message}`; the user agent and temp paths are scrubbed.

- `app-server-tool-call.jsonl`: one turn with the lockdown flags and Dool2's stripped model catalog. The stand-in asks
  for Dool2's `code` tool (Codex calls the MCP server without its own approval step), then for `exec` (Codex refuses
  it: "unsupported call: exec"), then answers.
- `app-server-steer-interrupt.jsonl`: a turn steered with `turn/steer` while the model works (the steered text becomes
  a `userMessage` item of the same turn), a second turn stopped with `turn/interrupt` (`turn/completed` status
  `interrupted`), then a steer with no turn running (refused: "no active turn to steer").

- `app-server-tools-0.172.0.json`: the tools Codex offered the model, with the `-c` flags only (`exec`, `wait`, and
  Dool2's server only behind them) and with the full lockdown of the built brain (Dool2's tools, the MCP resource
  readers and the clock), plus which parts of the person's own setup reached the prompt.

**Schema-derived, not live captures:**

- `app-server-schema-cases.jsonl`: notifications written to the 0.172.0 app-server v2 schema
  (`codex app-server generate-ts`) for what a stand-in cannot make a locked-down Codex do: built-in shell, file patch,
  web search, dynamic tool, image viewer, hook, sub-agent, a call to another MCP server, work on another thread, a
  sign-in error, an exhausted quota, and reasoning plus cache usage.

## `codex exec --json` (the per-round fallback, `src/parse.test.ts`)

Hand-written to the wire shapes Codex documents for `codex exec --json` (the `thread.* / turn.* / item.*` events and
the older `{ id, msg }` EventMsg shape), not captured from a paid run.

- `item-tool-call.jsonl`: current shape, one Dool2 MCP tool call, then an answer.
- `item-command-execution.jsonl`: current shape, Codex runs its built-in shell (a policy violation).
- `item-file-change.jsonl`: current shape, Codex edits a file with its built-in patch tool (a policy violation).
- `item-foreign-mcp.jsonl`: current shape, a tool call on an MCP server that is not Dool2's (a policy violation).
- `item-turn-failed.jsonl`: current shape, the turn fails.
- `msg-tool-call.jsonl`: older shape, streamed text, a Dool2 MCP tool call, then task_complete.
- `msg-exec-command.jsonl`: older shape, Codex runs its built-in shell (a policy violation).
