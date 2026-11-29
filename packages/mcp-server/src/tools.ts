// Advertise Dool2's few tools (@dool2/core TOOLS) to an MCP client in the shape `tools/list` returns: a name, the
// one-line description the model reads, and a JSON Schema for the arguments. The schemas live in @dool2/core
// (TOOL_INPUT_SCHEMAS) and mirror exactly what the engine's tool handler reads off each call, so a call the CLI makes
// maps straight onto a @dool2/core ToolCall with no guessing.

import { type ToolInputSchema, type ToolSpec, toolInputSchema } from '@dool2/core'

/** A JSON Schema object, kept loose — we only ever emit plain object schemas here. */
export type JsonSchema = ToolInputSchema

/** One entry of an MCP `tools/list` response. */
export interface McpToolDef {
  name: string
  description: string
  inputSchema: JsonSchema
}

/** Turn the shared TOOLS list into MCP tool defs with argument schemas. */
export function mcpToolDefs(tools: readonly ToolSpec[]): McpToolDef[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: toolInputSchema(t.name),
  }))
}
