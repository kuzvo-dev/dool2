# 0070. A hidden tab of its own for each sub-agent

- Status: Accepted
- Date: 2026-11-29
- Related: [0062 sub-agents](0062-sub-agents-v2.md), [0046 built-in browser](0046-built-in-browser.md),
  [0056 tab hand-off](0056-tab-handoff.md), [0064 big stop](0064-big-stop.md)

## Context

ADR 0062 gave the engine an `openTab` seam, but nothing filled it: every sub-agent drove the session's one page
bridge, so four explores fanned out onto one tab, a sub-agent could read or move the person's tab, and the "one
sub-agent per site" rule held only for the site the `task` call declared. The explore rule lived only in the engine.

## Decision

1. **A lease per sub-agent** (`packages/browser/src/tab-lease.ts`). `TabLedger` wraps the browser caller; each
   sub-agent gets a `TabLease` whose caller
   - opens tabs with `background: true` (the CdpBrowserCaller keeps the active tab, so the person's mirror and hand-offs
     never jump to a sub-agent's tab), and turns `focus` into a no-op;
   - reaches only the tabs it opened and the popups they opened (from the action receipt), and lists only those;
   - holds the sites its tabs are on: `open` or `navigate` to a site another live lease is on is refused with the
     reason, whatever site the `task` call declared (background tasks too, which have no turn-level slots);
   - when read-only (explore), refuses `type`, `input`, submit keys, non-GET/HEAD fetches, `pdf` and `remote` in the
     browser itself, under the engine's explore rule (defense in depth);
   - closes every tab on `release()`; later calls are refused.
2. **Wiring.** `buildHostBridges` returns `openTab(req)` when a browser caller exists: a lease (read-only for
   `explore`), a page bridge over it and a vault bridge bound to that page. `TaskHost.openTab` and Agentd's `openTab`
   now take `{ id, kind, site }`. The engine closes the tab in `finally` (done, error, abort); background tasks do the
   same; closing the bridges releases every lease. The desktop session passes it to Agentd.

## Why

- A page bridge already keeps its own tab id, so a tab per sub-agent is a scoped caller, not a second browser: one
  Chromium, one profile, the person's sign-ins, no extra start time.
- Enforcing the site rule where navigation happens covers sites a sub-agent reaches by itself, which the declared
  `site` cannot.
- A second check in the browser keeps an explore from typing even if the engine's rule is bypassed or changed.

## Consequences

- A click that takes a tab onto a site another lease holds is noticed after the fact (the site is recorded); only
  `open`/`navigate` are refused before they run.
- The main conversation's tabs are not in the ledger; it can still open any site.
- No recorder runs on sub-agent tabs (learn-by-watching records the main conversation only).
