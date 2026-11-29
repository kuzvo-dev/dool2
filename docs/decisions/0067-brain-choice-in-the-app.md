# 0067. The person picks Dool2's AI in the app; the built-in browser is on by default

- Status: Accepted
- Date: 2026-11-29
- Related: [0002 official agent programs](0002-official-agent-binaries.md), [0046 built-in browser](0046-built-in-browser.md),
  [0051 model roles](0051-model-roles-v2.md), [0054 resident Claude brain](0054-resident-claude-brain.md)

## Context

The desktop app always ran the scripted demo brain. A real AI was reachable only from the agentd CLI, through
`DOOL2_BRAIN` and `DOOL2_API_KEY`. Dool2's own browser was off unless `DOOL2_BUILTIN_BROWSER=1`. Both meant terminal
steps, which AGENTS.md rules out for users.

## Decision

1. **Settings → "The AI Dool2 uses"** lists four options, each with its state:
   - Claude Code;
   - Codex (no longer marked experimental since [0078](0078-codex-lockdown.md) offers only Dool2's tools);
   - the person's own API key;
   - the offline try-out mode.

   Detection (`apps/agentd/src/brain-options.ts`) only looks for the binary and runs the program's own sign-in check.
   It never runs a paid turn. The states are ready, installed but signed out, not on this computer, and needs a key.
2. **Start-up pick.** Use the saved choice while it is ready, else Claude Code when it is ready, else the try-out
   mode. The API path is used only after the person picks it; with Claude Code not ready, a ready Codex is picked.
3. **One switchable brain.** The daemon holds a `SwitchableBrain`. A new choice applies from the next message, and
   the browser, vault, pending approvals and relay link stay as they are. The finish check runs while a real AI is
   chosen.
4. **The API key** is sealed by the OS keychain (Electron `safeStorage`) before it is written to
   `<data>/desktop/brain.json` (0600). It is handed only to the API brain, never to the window or to Dool2's AI.
   Without a keychain the key is not saved.
5. **The built-in browser is on by default** in the desktop app and in `agentd` (`DOOL2_BUILTIN_BROWSER=0` turns it
   off; the smoke run and the scripted evals keep the fake page).

## Consequences

- A person who installed and signed in to Claude Code gets it on first start, with no setup.
- Dool2 still never handles a program's sign-in or tokens (ADR 0002). A signed-out program shows "sign in once in
  that program".
- The first start with the built-in browser downloads Chromium into the data folder (ADR 0046).
- The CLI keeps `DOOL2_BRAIN` and related settings for developers.
