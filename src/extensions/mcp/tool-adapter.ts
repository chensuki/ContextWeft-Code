import { createAjvValidator } from '../../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../../core/tool-registry/types.js';
import type { ToolResult } from '../../core/types.js';
import { TOOL_RESULT_SCHEMA, toolError } from '../../tools/_utils.js';
import { toLocalToolName } from './tool-name.js';
import { normalizeMcpResult } from './result-normalizer.js';
import type { McpToolCaller, McpToolDefinition } from './types.js';

/**
 * Creates a {@link Tool} proxy for one MCP server tool (SPEC §10.5 / §10.6).
 *
 * The adapter compiles the server-provided `inputSchema` with the AJV 2020-12
 * validator (MCP schemas cannot be reliably converted to Zod), namespaces the
 * name as `mcp__<serverId>__<toolName>`, and delegates execution to the injected
 * {@link McpToolCaller}. The caller is responsible for the real transport; this
 * factory only wires schema validation, source tagging, AbortSignal forwarding
 * and result normalization.
 *
 * The {@link ToolRegistry} already enforces timeout/permission/Hook ordering, so
 * the proxy propagates the context AbortSignal verbatim and lets the registry
 * fold the result through its output schema.
 *
 * @param serverId    - Configured MCP server identifier (already validated).
 * @param definition  - Tool metadata reported by the server.
 * @param caller      - Injected `tools/call` implementation (connected in Task 12).
 */
export function createMcpTool(
  serverId: string,
  definition: McpToolDefinition,
  caller: McpToolCaller,
): Tool {
  const localName = toLocalToolName(serverId, definition.name);
  const description =
    definition.description ?? `MCP tool ${definition.name} from server ${serverId}`;
  const input = createAjvValidator(definition.inputSchema);

  return {
    spec: {
      name: localName,
      description,
      input,
      outputSchema: TOOL_RESULT_SCHEMA,
      source: `mcp:${serverId}`,
    },
    run: (rawInput: unknown, context: ToolContext) =>
      runMcpTool(rawInput, context, caller, input.parse),
  };
}

/**
 * Runs the MCP tool body, factored out so the {@link Tool} wrapper stays a thin
 * adapter. The proxy parses the input with its compiled AJV validator before
 * invoking the network caller: MCP schemas come from untrusted external servers,
 * so the adapter validates defensively even though the ToolRegistry also parses
 * upstream. AJV error messages are recoverable so the LLM can correct arguments
 * and retry.
 */
async function runMcpTool(
  rawInput: unknown,
  context: ToolContext,
  caller: McpToolCaller,
  parse: (
    input: unknown,
  ) =>
    | { readonly success: true; readonly data: unknown }
    | { readonly success: false; readonly message: string },
): Promise<ToolResult> {
  const parsed = parse(rawInput);
  if (!parsed.success) return toolError(`Invalid MCP tool input: ${parsed.message}`, true);
  try {
    const result = await caller(parsed.data, context.abortSignal);
    return normalizeMcpResult(result);
  } catch (error) {
    // Network/transport/protocol failures map to recoverable results; schema or
    // naming errors are unrecoverable and surface earlier (compile/build time).
    const message = error instanceof Error ? error.message : String(error);
    return normalizeMcpResult(new Error(message));
  }
}
