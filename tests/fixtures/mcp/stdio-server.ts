/**
 * STDIO MCP server fixture for Task 12 integration tests (SPEC §10.3).
 *
 * Exposes a single `echo` tool that returns its `text` argument verbatim. The
 * server uses the low-level {@link Server} class plus {@link StdioServerTransport}
 * from `@modelcontextprotocol/sdk`, reads JSON-RPC over stdin/stdout and is
 * designed to be launched with `process.execPath` (`node --import tsx/esm`).
 *
 * The fixture stays alive until the client closes the transport (stdin EOF),
 * which is how the manager's cleanup path verifies no orphaned processes
 * remain after `close()` / abort.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const ECHO_TOOL = {
  name: 'echo',
  description: 'Echoes the provided text back to the caller.',
  inputSchema: {
    type: 'object' as const,
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
};

/** Builds the stdio server with list/call handlers for the echo tool. */
function createServer(): Server {
  const server = new Server(
    { name: 'stdio-fixture', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [ECHO_TOOL],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as { readonly text?: unknown };
    const text = typeof args.text === 'string' ? args.text : '';
    return {
      content: [{ type: 'text' as const, text }],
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
