# Decision records (ADR)

We record decisions that affect the structure of the project, together with why we made them. This keeps outside contributors from repeating the same discussions, and shows what to re-examine when a decision is changed later.

| No. | Decision | Status |
|---|---|---|
| [0001](0001-record-decisions.md) | Record decisions as ADRs | Accepted |
| [0002](0002-official-agent-binaries.md) | Run the official Claude Code and Codex unmodified | Accepted |
| [0003](0003-dool2-tools-only.md) | Turn off the agents' built-in tools and allow only Dool2 tools | Accepted |
| [0004](0004-electron.md) | Build the desktop app with Electron | Accepted |
| [0005](0005-no-containers.md) | Install as an all-in-one app, without containers | Accepted |
| [0006](0006-user-chrome-extension.md) | Use the browser through the user's own Chrome plus the Dool2 extension | Superseded by 0046 |
| [0007](0007-pc-first.md) | Finish the PC side first and attach the phone last | Accepted |
| [0008](0008-skills-cc-by-sa.md) | Publish skills under CC BY-SA 4.0 | Accepted |
| [0009](0009-node-sqlite.md) | Store records in Node's built-in SQLite | Accepted |
| [0010](0010-pay-as-you-go-opencode.md) | Without a subscription, use API keys and pay as you go (OpenCode) | Accepted |
| [0011](0011-login-vault.md) | Keep login details in the Dool2 vault, and have Dool2, not the AI, fill them in | Accepted (M2) |
| [0012](0012-phone-link.md) | Phone ↔ PC link: browser-native encryption, signed devices only, the relay sees only ciphertext | Accepted (M6) |
| [0013](0013-hands-mac-swift.md) | The PC-control helper is written per OS in that OS's own language (Swift on Mac) | Accepted (M4) |
| [0014](0014-connect-cards.md) | Add each service connection from a template (connect card `connect.json`) | Accepted (the procedure-doc part is superseded by 0018) |
| [0015](0015-one-conversation.md) | There is one conversation with Dool2 (one AI session carried across segments; tasks are cards inside the conversation) | Accepted |
| [0016](0016-five-tabs-life.md) | Five tabs (Chat, Feed, Ideas, Goals, Library) and Dool2's life record (goals, library, memory, feed) | Accepted |
| [0017](0017-phone-native-app.md) | The phone app is a store app only (Capacitor): drop the web app, and the official relay does not serve the app | Accepted |
| [0018](0018-service-connectors.md) | Services attach as connectors (per-service tools in `tools.json`): fixed extension engine, show only connected services' tools, retire `SKILL.md` | Accepted |
| [0019](0019-proactive-watch.md) | Proactive check: look at connected services twice a day and notify only what needs attention | Accepted |
| [0020](0020-connector-health.md) | Watching for broken service tools: auto-rest on real-use failures, nightly checks against the real sites with issues, draft fix PRs | Accepted |
| [0021](0021-connect-agent-takeover.md) | Connecting: when automatic login stalls, Dool2 takes over in the chat, and what it does is always visible in the chat | Accepted |
| [0022](0022-pc-file-tools.md) | PC files are only found, read and newly created, through Dool2 tools | Accepted |
| [0023](0023-my-pay-methods.md) | My payment methods: remember only what to pay with, never card numbers or payment passwords | Accepted |
| [0024](0024-pc-file-move-convert-print.md) | Moving PC files, converting photo formats and printing go through Dool2 tools with approval and undo | Accepted |
| [0025](0025-know-ledger.md) | What Dool2 knows: keep looked-up facts and past actions, and let the AI judge whether to use them | Accepted |
| [0026](0026-vault-view-edit.md) | Users can view and edit vault passwords on the phone or PC | Accepted (amends ADR 0011) |
| [0027](0027-finish-check.md) | Before finishing a task, Dool2 checks once more and, if something is left, continues on its own | Accepted (back on 2026-11-25 with drafts) |
| [0028](0028-web-release-update.md) | The desktop app is downloaded from the web, and new versions are fetched by the app itself from a signed notice | Accepted |
| [0029](0029-language-and-region.md) | Language and region are separate settings; the repo is English, the product is multilingual | Accepted |
| [0030](0030-auto-approve.md) | Auto-approve: everything except payments without an approval card | Accepted (review added 2026-11-25; extended by 0047, becomes level 2) |
| [0031](0031-quick-check-watch.md) | Quick checks: watches check every minute without the AI, and wake it only on a change | Accepted |
| [0032](0032-pinned-instructions.md) | Instructions are pinned per segment; what changes rides on the next message | Accepted |
| [0033](0033-tools-on-demand.md) | Rarely used tools are found and run on demand | Accepted |
| [0034](0034-remembered-routes.md) | Remembered routes: walk a known path on a site without the AI at each click | Accepted |
| [0035](0035-resident-agent-session.md) | One resident Claude Code program per conversation segment | Accepted |
| [0036](0036-cache-aware-segments.md) | Cache-aware segments: switch after an hour away, with the handoff made while the cache lives | Accepted |
| [0037](0037-model-profiles.md) | Model profiles and role routing: side jobs on a small model, one table for what differs per model | Accepted |
| [0038](0038-task-sessions.md) | The conversation hands longer work to a task session: split tools, steering through the next tool result, one result per task | Accepted |
| [0039](0039-connector-packs.md) | Service cards and connectors arrive as signed packs, without a new app version: never older, unreadable files fall back, test PCs first | Accepted |
| [0040](0040-instructions-as-files.md) | Dool2's instructions live in prompts/ text files and can arrive in a connector pack; the money rules stay in code | Accepted |
| [0041](0041-connection-is-an-account.md) | A connection is a specific account: Dool2 reads which account a service shows, asks when Chrome holds another one, and lets the person pick Google accounts instead of typing a password | Accepted |
| [0042](0042-store-app-push.md) | Store app notifications go through FCM via the official relay, with the content encrypted by the PC with the phone's own key | Accepted |
| [0043](0043-chip-approval-keys.md) | Approvals are signed by keys in the phone's security chip; payments and transfers only after the phone lock (can be turned off, with the lock) | Accepted |
| [0044](0044-recipes.md) | Recipes: keep the steps that got a request done, and offer them on the next request like it | Accepted |
| [0045](0045-tools-are-shortcuts.md) | Dool2 thinks for itself: broad hands, tools as shortcuts, safety at the action | Accepted |
| [0046](0046-built-in-browser.md) | Dool2's own browser: a downloaded Chromium, hidden, no extension | Accepted |
| [0047](0047-autonomy-levels.md) | Three autonomy levels the user chooses: ask, auto, full-auto (auto-approve of 0030 becomes level 2) | Accepted (extends 0030, amends 0011/0023) |
| [0048](0048-skill-shape.md) | Skill shape: functions, data paths, risk points and block notes next to SKILL.md | Accepted |
| [0049](0049-hook-based-turn-loop.md) | The turn loop has hooks, runs tools in parallel, and takes messages mid-turn | Accepted |
| [0050](0050-context-and-prompt-cache.md) | Context management (clear old tool output, summarize at ~85%) and a cached stable prefix with per-request hit rate | Accepted |
| [0051](0051-model-roles-v2.md) | Model roles in v2: judge, summarize and review on the small model of the same brain, per-request model | Accepted |
| [0052](0052-task-contract-finish-check-v2.md) | Task contract, finish check (max 3, stuck ladder, unsourced numbers) and ask budget in the v2 engine | Accepted |
| [0053](0053-persona-prompt-files-v2.md) | v2's instructions live in prompt files (Korean persona, base rules) built into the engine; progress is one in-place line | Accepted |
| [0054](0054-resident-claude-brain.md) | The Claude brain keeps one program per conversation segment and takes messages mid-turn | Accepted |
| [0055](0055-recipes-v2-replay.md) | Recipes v2: keep the code that got a request done, and run it whole on the next one | Accepted |
| [0056](0056-tab-handoff.md) | Hand one tab to the person for a CAPTCHA or an identity check | Accepted |
| [0058](0058-daemon-skill-library.md) | The daemon reads skills from one live library: built-in, signed pack, and the person's own | Accepted |
| [0059](0059-skill-notes-ride-with-the-message.md) | Matched site skills ride with the message; the system prompt stays the same for a segment | Accepted |
| [0060](0060-page-only-recipient.md) | Approval cards name the recipient and warn when only the page named it | Accepted |
| [0061](0061-memory-ledger-v2.md) | What Dool2 knows: one ledger of facts, done items and the person's words; only relevant lines are injected, as data | Accepted |
| [0062](0062-sub-agents-v2.md) | Sub-agents: read-only explore on the small model and work forks, each in its own tab; they never talk to the person | Accepted |
| [0063](0063-ask-cards-v2.md) | Cards that ask the person (scope, confirm with a draft, question), batched, answered in the same turn on desktop or phone | Accepted |
| [0064](0064-big-stop.md) | One big stop on every screen | Accepted |
| [0065](0065-forget-lost-phone.md) | Forget a lost phone, from this PC only | Accepted |
| [0067](0067-brain-choice-in-the-app.md) | The person picks Dool2's AI in the app; the built-in browser is on by default | Accepted |
| [0069](0069-proactive-checks-v2.md) | Proactive checks and routines: hourly daytime look at due done items and RRULE routines in hidden sessions; only news reaches the person | Accepted |
| [0070](0070-sub-agent-tabs.md) | A hidden tab of its own for each sub-agent: a browser lease scoped to its tabs, one per site, read-only for explore, closed when it ends | Accepted |
| [0071](0071-claude-session-isolation.md) | Dool2's Claude session loads none of the person's own Claude Code settings, hooks, plugins or CLAUDE.md; sign-in unchanged | Accepted |
| [0072](0072-recipient-from-page-context.md) | A button that names nobody: read its recipient from the page text around it | Accepted |
| [0073](0073-brain-prewarm.md) | Start the brain before the first message: when the app opens, the AI changes, the person types, or the phone app opens | Accepted |
| [0074](0074-routines-hand.md) | Routines are also a hand of the code tool: list, add, update, remove through the gate (remove is a deletion) | Accepted |
| [0075](0075-proactive-notes-to-the-phone.md) | Routine and proactive-check results reach the paired phone over the relay and the installed app's conversation; ask cards over local HTTP | Accepted |
| [0076](0076-sub-agent-brains.md) | A brain session of its own for each sub-agent: its own program and tool server; a work fork continues a copy of the parent's CLI session | Accepted |
| [0077](0077-resident-codex-brain.md) | The Codex brain keeps one `codex app-server` thread per conversation segment: steering, stop, usage, sub-agents and prewarm; `exec --json` stays the fallback | Accepted |
| [0078](0078-codex-lockdown.md) | Codex offers only Dool2's tools (Dool2's copy of its model catalog, more switches off) and loads none of the person's own hooks, skills, instructions or MCP servers | Accepted |
| [0079](0079-store-app-chip-signed-changes.md) | The store app signs the spending cap and a hand-over to a new phone with its chip key (v1-compat link) | Accepted |
| [0080](0080-store-app-wake-ups.md) | Store app notifications on v2 are generic wake-ups sealed with the phone's key | Accepted |
| [0081](0081-store-app-life-tabs.md) | The store app's Feed, Ideas, Goals and Library tabs read v2 routines, the memory ledger, routine results and the files Dool2 saved | Accepted |
| [0082](0082-side-chats-and-panel.md) | Side chats on the store app are hidden sessions with their own history and tab; the Dool2 panel shows routines, the memory ledger and recent tasks | Accepted |
| [0083](0083-store-app-settings-rows.md) | The store app's settings rows on v2: chip-signed level raise, payment methods and start over; PC name and problem report | Accepted |
| [0084](0084-phone-inputs.md) | What the store app may put in front of Dool2: photos, the fields-only form, one-tap sign-in, SMS codes | Accepted |

## How to write a new decision

1. Create a file named `NNNN-short-english-name.md` with the next number.
2. Fill in the template below. It does not have to be long. The **Why** matters most.
3. Open a PR. When you overturn an existing decision, change the old document's status to "Superseded by NNNN" and do not delete it.

```markdown
# NNNN. Decision title

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD

## Context
What had to be decided, and what constraints applied?

## Decision
What did we decide?

## Why
Why was this the best option? What other options did we consider?

## Consequences
The benefits of this decision, what we accept as costs, and the conditions under which to revisit it.
```
