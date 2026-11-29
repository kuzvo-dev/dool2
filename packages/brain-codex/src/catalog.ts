// Codex's model catalog with only plain tools in it (ADR 0003, 0078; after v1's catalog.ts).
//
// Which built-in tools Codex offers the model is decided per model in its catalog, not by a switch. In codex-cli
// 0.172.0 every listed model has `tool_mode: "code_mode_only"`: the model gets one JavaScript tool, `exec` (plus
// `wait`), and Dool2's tools are reachable only from inside a script, which is not one visible step in Dool2's work
// log. Most also carry `multi_agent_version` (sub-agent tools). Seen on a local stand-in for the model: with only the
// `-c` lockdown flags the request offers `exec` and `wait`, and Dool2's server only as a deferred namespace.
//
// Codex reads the catalog from `model_catalog_json` when it is set, so Dool2 writes its own copy of the installed
// program's catalog (`codex debug models`, offline) with, for every model:
//   tool_mode "direct"                      tools are offered one by one, no JavaScript tool
//   multi_agent_version removed             no sub-agent tools
//   supports_search_tool false              Dool2's tools are offered up front, not behind a search tool
//   node_repl_disabled true                 no script runner
//   apply_patch_tool_type null              no file-patch tool
// Seen on the stand-in with the copy: the request offers Dool2's `code`, the MCP resource readers (they reach only
// Dool2's server) and the clock; a scripted call to `exec` is refused by Codex ("unsupported call: exec").
//
// Fail closed: if the catalog cannot be printed and no earlier copy exists, Codex is not started.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpawnCli } from '@dool2/brain-cli-util'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/** Where Dool2 keeps its copy. Not a secret: the catalog is what `codex debug models` prints for anyone. */
export const CATALOG_DIR = join(tmpdir(), 'dool2-codex')
export const CATALOG_FILE = 'model-catalog.json'

/** The catalog with every model set to offer only plain tools (no JavaScript tool, no sub-agents, no tool search). */
export function onlyDool2Catalog(raw: unknown): Json {
  const models = isObj(raw) ? raw.models : undefined
  if (!Array.isArray(models) || models.length === 0) throw new Error('Codex model catalog has no models')
  return {
    ...(raw as Json),
    models: models.map((m) => {
      if (!isObj(m)) throw new Error('Codex model catalog has an unreadable model')
      const { multi_agent_version: _v, multi_agent_reasoning_effort: _e, ...rest } = m
      return {
        ...rest,
        tool_mode: 'direct',
        supports_search_tool: false,
        node_repl_disabled: true,
        apply_patch_tool_type: null,
      }
    }),
  }
}

/**
 * Write Dool2's catalog from the installed program's own and return its path. If the program cannot print it, a copy
 * written earlier is used; with none, this throws and the caller does not start Codex.
 */
export async function writeOnlyDool2Catalog(
  bin: string,
  spawn: SpawnCli,
  dir: string = CATALOG_DIR,
): Promise<string> {
  const path = join(dir, CATALOG_FILE)
  try {
    const proc = spawn(bin, ['debug', 'models'], {})
    let out = ''
    for await (const line of proc.lines) out += `${line}\n`
    const { code, stderrTail } = await proc.exit
    if (code !== 0) throw new Error(stderrTail.trim().slice(-200) || `exit ${code}`)
    const catalog = onlyDool2Catalog(JSON.parse(out))
    mkdirSync(dir, { recursive: true })
    writeFileSync(path, JSON.stringify(catalog))
    return path
  } catch (err) {
    if (existsSync(path)) return path
    throw err
  }
}
