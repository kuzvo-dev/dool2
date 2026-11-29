#!/usr/bin/env node
// The agentd CLI. Two commands:
//
//   agentd say "<message>" [--url <tabUrl>] [--level ask|auto|full]
//       Start the service in-process, run one turn against a built-in demo brain, print every event, and exit. Runnable
//       from the terminal with no real model — a smoke for the whole engine+gate+approvals spine. The demo brain reads
//       the open page with the `code` hand (page.snapshot); with DOOL2_BUILTIN_BROWSER=0 the page bridge is a fake, so
//       this works offline.
//
//   agentd serve [--port <n>]
//       Start the local HTTP API and keep running. Prints the base URL and the bearer token to use.
//
// A real brain (Claude Code / Codex / the pi fork) is selected by config/env (chooseBrain, brain-config.ts): set
// DOOL2_BRAIN=claude|codex|pi (+ DOOL2_API_KEY for pi, or have the CLI signed in). With nothing set it falls back to
// the scripted demo brain. Dool2's own hidden Chromium is on by default; DOOL2_BUILTIN_BROWSER=0 uses the offline fake
// page instead (the offline smoke).

import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Agentd, type AgentdEvent } from './agentd.js'
import { brainConfigFromEnv, chooseBrain } from './brain-config.js'
import { buildHostBridges } from './bridges.js'
import { startHttpServer } from './http.js'
import { LearnController } from './learn.js'
import { PackUpdater, packOptionsFromEnv } from './pack-update.js'
import { RecipeBook } from './recipes.js'
import { hiddenRunner, InMemoryRoutineStore, ProactiveRunner } from './routines.js'
import { openSkillLibrary, skillDirs } from './skills.js'

interface Args {
  command: string
  positional: string[]
  flags: Record<string, string | boolean>
}

function parseArgs(argv: string[]): Args {
  const [command = 'help', ...rest] = argv
  const positional: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] ?? ''
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = rest[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positional.push(token)
    }
  }
  return { command, positional, flags }
}

/** Dool2's own hidden browser is on by default (ADR 0067); DOOL2_BUILTIN_BROWSER=0 uses the offline fake page. */
function builtinBrowserOn(): boolean {
  const v = (process.env.DOOL2_BUILTIN_BROWSER ?? '').trim().toLowerCase()
  return !(v === '0' || v === 'false' || v === 'off' || v === 'no')
}

/** Learn-by-watching: on by default when the built-in browser is on; DOOL2_LEARN=0 turns it off, =1 forces it. */
function learnOn(): boolean {
  const v = process.env.DOOL2_LEARN
  if (v === '0' || v === 'false') return false
  if (v === '1' || v === 'true') return true
  return builtinBrowserOn()
}

/** Recipes (ADR 0055): on by default; DOOL2_RECIPES=0 turns capture off. */
function recipesOn(): boolean {
  const v = process.env.DOOL2_RECIPES
  return !(v === '0' || v === 'false')
}

function dataDir(): string {
  return process.env.DOOL2_DATA_DIR ?? join(homedir(), '.dool2')
}

function makeAgentd(
  level: 'ask' | 'auto' | 'full',
  url?: string,
): { agentd: Agentd; close: () => Promise<void>; brainLabel: string; packs: PackUpdater } {
  // Pick the brain from config/env (default: the scripted demo brain). Build it BEFORE the bridges so a bad config
  // (e.g. DOOL2_BRAIN=pi with no key) fails fast without opening a browser. The demo brain opens `url` first only
  // when the built-in browser is on; a real brain decides for itself.
  const config = brainConfigFromEnv()
  const demoUrl = builtinBrowserOn() ? url : undefined
  const brain = chooseBrain(config, { ...(demoUrl !== undefined ? { demoUrl } : {}) })
  // The skill library: built-in skills + the installed pack + the person's own approved skills (skills.ts). The engine
  // re-reads it every turn; the vault reads each skill's `login` hints to find the right login fields on a site.
  const dirs = skillDirs(dataDir())
  const library = openSkillLibrary(dirs)
  // Signed skill packs from the release feed (pack-update.ts); `serve` starts the periodic check.
  const packs = new PackUpdater({
    dirs,
    library,
    ...packOptionsFromEnv(),
    ...(process.env.DOOL2_APP_VERSION ? { appVersion: process.env.DOOL2_APP_VERSION } : {}),
    log: (l) => console.log(`[packs] ${l}`),
  })
  // Learn-by-watching: the controller is the recorder sink (page/vault report acting steps to it) AND the draft
  // store. The browser caller lives inside buildHostBridges, so it hands back the recorder factory, which we set on
  // the controller afterwards (breaking the construction order).
  const learn = new LearnController()
  const built = buildHostBridges({
    builtinBrowser: builtinBrowserOn(),
    dataDir: dataDir(),
    skills: () => library.skills().map((s) => s.meta),
    learn: learnOn(),
    recorderSink: learn,
  })
  if (built.newRecorder) learn.setFactory(built.newRecorder)
  // A real brain gets the task contract + finish check on its small model (ADR 0052); the demo brain does not.
  const realBrain = (config.brain ?? 'demo') !== 'demo'
  const agentd = new Agentd({
    brain,
    bridges: built.bridges,
    level,
    learn,
    skills: library,
    localSkills: { dir: dirs.local, library },
    finishCheck: realBrain,
    ...(recipesOn() ? { recipes: new RecipeBook({ dir: dirs.recipes }) } : {}),
    ...(config.model ? { model: config.model } : {}),
  })
  // Tab hand-offs (ADR 0056) show and drive the live browser tab.
  if (built.caller) agentd.handoff.setCaller(built.caller)
  // Closing also ends what the brain keeps between turns (the resident Claude program and its tool server).
  const close = async (): Promise<void> => {
    await brain.close?.()
    await built.close()
  }
  return { agentd, close, brainLabel: brain.label, packs }
}

function printEvent(event: AgentdEvent): void {
  switch (event.type) {
    case 'text':
      console.log(`  ${event.text}`)
      break
    case 'thinking':
      console.log(`  (thinking) ${event.text}`)
      break
    case 'tool_call':
      console.log(`  -> ${event.name}(${JSON.stringify(event.args)})`)
      break
    case 'tool_result':
      console.log(`  <- ${event.isError ? '[error] ' : ''}${event.content}`)
      break
    case 'notice':
      console.log(`  [notice] ${event.text}`)
      break
    case 'gate':
      console.log(`  [gate] ${event.decision} ${event.tier} "${event.label}" (${event.reason})`)
      break
    case 'approvalNeeded':
      console.log(
        `  [approval needed] "${event.card.label}" ${event.card.amountKrw ?? ''} hash=${event.card.hash.slice(0, 12)}…`,
      )
      break
    case 'blocked':
      console.log(`  [blocked] "${event.label}" (${event.reason})`)
      break
    case 'draft': {
      const pct = Math.round(event.coverage.clickFreeRatio * 100)
      console.log(
        `  [draft] ${event.merged ? 'updated' : 'new'} site skill "${event.id}" (${event.host}) — review pending; ` +
          `coverage ${event.coverage.covered}/${event.coverage.total}, click-free ${pct}%`,
      )
      break
    }
    case 'recipe':
      if (event.event === 'saved')
        console.log(`  [recipe] ${event.updated ? 'refreshed' : 'kept'} ${event.id} (${event.steps} steps)`)
      else if (event.event === 'hit')
        console.log(
          `  [recipe] replayed ${event.id} in ${event.ms ?? '?'} ms (saved ${event.savedMs ?? 0} ms)`,
        )
      else if (event.event === 'miss')
        console.log(
          `  [recipe] ${event.id} stopped at step ${event.step ?? '?'} (${event.reason ?? 'changed'})`,
        )
      else console.log(`  [recipe] ${event.event} ${event.id}`)
      break
    case 'turn_end':
      console.log(`  [turn end: ${event.stop}]`)
      break
  }
}

async function cmdSay(args: Args): Promise<number> {
  const message = args.positional.join(' ').trim()
  if (!message) {
    console.error('usage: agentd say "<message>" [--url <tabUrl>] [--level ask|auto|full]')
    return 2
  }
  const level = normalizeLevel(args.flags.level)
  const url = typeof args.flags.url === 'string' ? args.flags.url : undefined

  const { agentd, close, brainLabel } = makeAgentd(level, url)
  console.log(
    `agentd say  brain=${brainLabel}  level=${level}${url ? `  url=${url}` : ''}  browser=${builtinBrowserOn() ? 'built-in' : 'fake'}`,
  )
  console.log(`you: ${message}`)
  console.log('events:')
  try {
    const result = await agentd.send(message, { ...(url !== undefined ? { url } : {}), onEvent: printEvent })
    console.log('---')
    console.log(
      `stop=${result.stop}  gate decisions=${result.gateDecisions.length}  approvals=${result.approvalsNeeded.length}  blocked=${result.blocked.length}`,
    )
    return 0
  } finally {
    await close()
  }
}

async function cmdServe(args: Args): Promise<number> {
  const level = normalizeLevel(args.flags.level)
  const port = typeof args.flags.port === 'string' ? Number(args.flags.port) : 0
  const token = process.env.DOOL2_AGENTD_TOKEN ?? randomBytes(24).toString('hex')

  const { agentd, close, brainLabel, packs } = makeAgentd(level)
  agentd.setLevel(level)
  const stopPacks = packs.start()
  // The proactive check and routines (ADR 0069): hidden sessions, and a line here only when there is something to tell.
  const proactive = new ProactiveRunner({
    memory: agentd.memoryLedger,
    routines: new InMemoryRoutineStore(),
    run: hiddenRunner(agentd),
    notify: (note) => console.log(`[proactive] ${note.source}: ${note.text}`),
  })
  proactive.start()
  agentd.useRoutines(proactive)
  const http = await startHttpServer({
    agentd,
    token,
    port,
    proactive,
    log: (l) => console.log(`[agentd] ${l}`),
  })
  console.log(`agentd serving at ${http.url}  brain=${brainLabel}`)
  console.log(`token: ${token}`)
  console.log(
    'POST /pair  POST /message  POST /approve  POST /level  POST /spending-cap  POST /revoke-full-auto  GET /spending  GET /pending  GET /drafts  GET /health',
  )

  const stop = async (): Promise<void> => {
    stopPacks()
    proactive.stop()
    await http.close()
    await close()
    process.exit(0)
  }
  process.on('SIGINT', () => void stop())
  process.on('SIGTERM', () => void stop())
  return new Promise<number>(() => {}) // run until signalled
}

function normalizeLevel(v: string | boolean | undefined): 'ask' | 'auto' | 'full' {
  if (v === 'auto' || v === 'full') return v
  return 'ask'
}

function help(): void {
  console.log(`agentd — the Dool2 v2 daemon

  agentd say "<message>" [--url <tabUrl>] [--level ask|auto|full]
      Run one turn and print the events. Uses the demo brain offline; set DOOL2_BRAIN for a real one.

  agentd serve [--port <n>] [--level ask|auto|full]
      Start the local HTTP API (127.0.0.1, bearer token) and keep running.

Brain: DOOL2_BRAIN=claude|codex|pi (default: demo). pi needs DOOL2_API_KEY; claude/codex use their installed,
       signed-in CLI. DOOL2_MODEL, DOOL2_BRAIN_BASEURL, DOOL2_BRAIN_PROVIDER (anthropic|openai) tune it.
Env:   DOOL2_BUILTIN_BROWSER=0 uses an offline fake page instead of Dool2's own hidden Chromium (on by default);
       DOOL2_DATA_DIR sets the data folder;
       DOOL2_AGENTD_TOKEN pins the serve token. Skill packs: DOOL2_PACK_CHANNEL=stable|beta|off, DOOL2_PACK_URL,
       DOOL2_PACK_KEY (an extra signing key).`)
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  switch (args.command) {
    case 'say':
      return cmdSay(args)
    case 'serve':
      return cmdServe(args)
    default:
      help()
      return 0
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  },
)
