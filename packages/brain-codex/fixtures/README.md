# Codex `exec --json` fixtures

Event streams pinned for the parser tests (`src/parse.test.ts`). They follow the wire shapes Codex documents for
`codex exec --json` (the `thread.* / turn.* / item.*` events and the item types in its `exec_events` module) and the
older `{ id, msg }` EventMsg shape. They are hand-written to that schema, not captured from a paid run; replace them
with a real capture from the pinned build when one is taken.

- `item-tool-call.jsonl`: current shape, one Dool2 MCP tool call, then an answer.
- `item-command-execution.jsonl`: current shape, Codex runs its built-in shell (a policy violation).
- `item-file-change.jsonl`: current shape, Codex edits a file with its built-in patch tool (a policy violation).
- `item-foreign-mcp.jsonl`: current shape, a tool call on an MCP server that is not Dool2's (a policy violation).
- `item-turn-failed.jsonl`: current shape, the turn fails.
- `msg-tool-call.jsonl`: older shape, streamed text, a Dool2 MCP tool call, then task_complete.
- `msg-exec-command.jsonl`: older shape, Codex runs its built-in shell (a policy violation).
