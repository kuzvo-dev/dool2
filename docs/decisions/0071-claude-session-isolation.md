# 0071. Dool2's Claude session loads none of the person's own Claude Code setup

- Status: Accepted
- Date: 2026-11-29
- Related: [0003 Dool2 tools only](0003-dool2-tools-only.md), [0054 resident Claude brain](0054-resident-claude-brain.md)

## Context

Dool2 runs the official `claude` CLI in an empty folder with only Dool2's MCP tools (`--strict-mcp-config`,
`--tools ""`). The CLI still read the person's own settings: their hooks ran on every start (a SessionStart hook's
output was injected into Dool2's context), their enabled plugins loaded skills and commands, and their global
CLAUDE.md shaped the answers. That is someone else's prompt inside Dool2's session, and hooks are programs that run on
Dool2's turns.

## Decision

Every Claude turn (per round and resident) passes the CLI's own flags `--setting-sources ""` and
`--disable-slash-commands` (`CLAUDE_ISOLATION_FLAGS`, `packages/brain-claude/src/args.ts`):

- `--setting-sources ""` loads none of the user, project or local settings files, so no hooks, enabled plugins,
  permission rules or CLAUDE.md;
- `--disable-slash-commands` drops skills and commands.

Sign-in is untouched: the CLI reads its own credentials as before. `--bare` was rejected because it turns the
subscription sign-in off (API key only).

Checked once on Claude Code 2.1.325 with a tiny haiku turn: the init event lists only the CLI's built-in plugins, no
skills, commands or MCP servers, no hook ran, and the model said its instructions did not mention what the person's
CLAUDE.md says. That run is pinned in `packages/brain-claude/fixtures/isolated-init.jsonl`.

## Why

- The flags are the CLI's documented ones, so Dool2 keeps running the official program unmodified and never touches
  sign-in.
- An empty setting source is narrower than listing what to skip: a new kind of user setting stays out by default.

## Consequences

- Managed (organization) settings still apply; they are the organization's to set.
- The CLI's built-in plugins still load; they are part of the official program.
- A CLI that renames these flags fails the fixture test, and the next real check should be rerun.
