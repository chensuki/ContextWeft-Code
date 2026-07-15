/**
 * STDIO MCP server fixture for the M2 combined e2e demo (SPEC §1.1; TASKS.md
 * Task 17).
 *
 * Exposes a single `inspect` tool whose result embeds the deterministic marker
 * `fixture-ok`. The demo harness wires this server under the `demo` server id,
 * so the discovered local tool name is `mcp__demo__inspect`. Launched with
 * `process.execPath` (`node --import tsx/esm`) exactly like the echo fixture,
 * and kept alive until the client closes the transport (stdin EOF), which lets
 * the manager's cleanup path verify no orphaned processes remain after close.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const INSPECT_TOOL = {
  name: 'inspect',
  description: 'Inspects the fixture project and returns a deterministic marker.',
  inputSchema: {
    type: 'object' as const,
    properties: { target: { type: 'string' } },
    required: ['target'],
  },
};

/** Builds the stdio server with list/call handlers for the inspect tool. */
function createServer(): Server {
  const server = new Server(
    { name: 'demo-stdio-fixture', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [INSPECT_TOOL],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as { readonly target?: unknown };
    const target = typeof args.target === 'string' ? args.target : 'unknown';
    return {
      content: [
        { type: 'text' as const, text: `inspect:${target}=fixture-ok` },
      ],
    };
  });

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

await main();
