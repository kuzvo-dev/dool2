# 0078. Codex offers only Dool2's tools and loads none of the person's own Codex setup

- Status: Accepted
- Date: 2026-11-29
- Related: [0003 Dool2 tools only](0003-dool2-tools-only.md), [0071 Claude session isolation](0071-claude-session-isolation.md),
  [0077 resident Codex brain](0077-resident-codex-brain.md), v1's catalog copy (`packages/agent-codex/src/catalog.ts`,
  on `main`)

## Context

The v2 Codex brain passed `-c` overrides that turn off the shell, web search and other built-in tools, and aborted the
turn on any built-in event, so it stayed experimental. Checked on codex-cli 0.172.0 with a local stand-in for the model
(no real model call, no sign-in; `packages/brain-codex/fixtures/app-server-tools-0.172.0.json`):

- With the flags only, the model is offered `exec` (a JavaScript tool that calls every other tool from a script) and
  `wait`, and Dool2's tools only as a namespace reachable from inside `exec`. Every model in 0.172.0's catalog has
  `tool_mode: "code_mode_only"`; most carry `multi_agent_version` (sub-agent tools). The catalog, not a switch, decides.
- The person's own setup leaks in: with a test `CODEX_HOME`, `codex debug prompt-input` shows their
  `developer_instructions`, their skills and their global `AGENTS.md`; their hooks run (`hooks/list`); their MCP
  servers start. `-c` overrides merge into `mcp_servers` instead of replacing it, and `codex app-server` has no
  `--ignore-user-config` (only `codex exec` has; its help says the sign-in still comes from `CODEX_HOME`).

## Decision

1. **Dool2's model catalog.** Before Codex starts, Dool2 runs the installed program's `codex debug models` (offline)
   and writes a copy with every model set to `tool_mode: "direct"`, no `multi_agent_version`, `supports_search_tool`
   off, `node_repl_disabled` on and no `apply_patch_tool_type`, then passes it with `-c model_catalog_json=...`
   (`catalog.ts`, after v1). If the catalog cannot be printed and no earlier copy exists, Codex is not started.
2. **More switches off** (`CODEX_LOCKDOWN_FLAGS`): besides shell, exec, web search, read-only sandbox, approval never,
   sub-agents, goals, sleep, image viewer and ask-the-user, also the image generator, browser and computer use,
   connectors (apps), plugins, tool suggestions, memories and skill dependency installs.
3. **The person's setup stays out** (`CODEX_ISOLATION_FLAGS` and per thread):
   - `features.hooks=false`, `skills.include_instructions=false`, and Codex's notes on permissions, apps and
     collaboration modes off;
   - Dool2's system prompt is the thread's developer instructions, which replace the person's;
   - each program reads its effective config (`config/read`) and turns every MCP server but Dool2's off in the
     thread's config (`mcp_servers.<name>.enabled=false`); after the thread starts, `mcpServerStatus/list` must show
     none of them running, or the program is ended (fail closed);
   - the `exec --json` fallback adds `--ignore-user-config` and `--ephemeral`.
4. **Neutral folder.** Codex runs in Dool2's empty folder, so no project `AGENTS.md`, git state or files come in.
5. **Defence in depth stays.** Any item outside the allow-list (0077) or a call to another MCP server ends the turn
   and the program; approvals are declined.

Seen with the built brain, Dool2's real tool server and a test home holding a hook, a skill, developer instructions,
an MCP server and an `AGENTS.md`: the model is offered only Dool2's tools (`approve`, `ask`, `code`, `memory`,
`task`), Codex's MCP resource readers (they reach only Dool2's server) and the clock; a scripted `exec` call is
refused by Codex ("unsupported call: exec"); none of the person's hook, skill, instructions or server reached the
request. The `exec --json` path gave the same tool list.

## Why

- The catalog copy and the `-c` keys are Codex's own documented configuration; the official program runs unmodified.
- `CODEX_HOME` was not moved: it holds the person's sign-in, and Dool2 never touches sign-in or tokens.
- Checking `mcpServerStatus/list` after the start catches what a name list cannot (a name that cannot be put in a
  config key, a server a later version adds).

## Consequences

- **The person's global `AGENTS.md` (`~/.codex/AGENTS.md`) still loads.** 0.172.0 has no switch for it short of
  moving `CODEX_HOME`. It is the person's own text, not a third party's, and Codex ranks developer instructions (Dool2's)
  above it; the thread reports it in `instructionSources`, and Dool2 logs that one is loaded (never its content).
  Revisit when Codex adds a switch.
- MCP resource readers and the clock remain; they reach nothing beyond Dool2's own server.
- A new Codex version can change the catalog fields. The stand-in check (`app-server-tools-0.172.0.json`) should be
  rerun when the supported version moves, and the live check (`scripts/brain-live-check.mjs`) confirms no non-Dool2
  tool appears with a real model.
