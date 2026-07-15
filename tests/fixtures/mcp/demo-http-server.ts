/**
 * Loopback Streamable HTTP MCP server fixture for the M2 combined e2e demo
 * (SPEC §1.1; TASKS.md Task 17).
 *
 * Mirrors `http-server.ts` but exposes the `inspect` tool (returning the
 * deterministic marker `fixture-ok`) so the demo harness can discover
 * `mcp__demo__inspect`. Speaks the stateless Streamable HTTP wire protocol
 * directly over `node:http` (no SDK server transport / web framework dep) and
 * listens on a random loopback port. The expanded Authorization header is
 * compared against `expectedAuthorization`; the secret itself is never echoed
 * back — only whether it matched — so logs/results cannot leak it through the
 * fixture.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** MCP protocol version the fixture advertises on `initialize`. */
const PROTOCOL_VERSION = '2025-11-25';

/** Options that shape the demo fixture's behavior. */
export interface DemoHttpFixtureOptions {
  /**
   * When set, every request must carry an `Authorization` header exactly equal
   * to this value or the server responds `401`. Used to prove expanded headers
   * reach the server while staying out of logs.
   */
  readonly expectedAuthorization?: string;
}

/** Handle to a running fixture, including the base URL clients should target. */
export interface DemoHttpFixtureHandle {
  /** Base URL pointing at the loopback port (the single MCP endpoint). */
  readonly url: string;
  /** Stops the HTTP server; idempotent. */
  close(): Promise<void>;
}

/** The single `inspect` tool the fixture advertises and implements. */
const INSPECT_TOOL = {
  name: 'inspect',
  description: 'Inspects the fixture project and returns a deterministic marker.',
  inputSchema: {
    type: 'object',
    properties: { target: { type: 'string' } },
    required: ['target'],
  },
};

/** Builds the JSON-RPC response object for one request id. */
function jsonrpcResult(id: unknown, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

/** Reads and parses the JSON body of one incoming request. */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/** Builds the response body for one JSON-RPC request handled by the fixture. */
function handleRpc(body: unknown): string | undefined {
  if (body === undefined || typeof body !== 'object' || body === null) return undefined;
  const message = body as { readonly method?: unknown; readonly id?: unknown; readonly params?: unknown };
  switch (message.method) {
    case 'initialize':
      return jsonrpcResult(message.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'demo-http-fixture', version: '0.1.0' },
      });
    case 'tools/list':
      return jsonrpcResult(message.id, { tools: [INSPECT_TOOL] });
    case 'tools/call': {
      const params = (message.params ?? {}) as { readonly arguments?: unknown };
      const args = (params.arguments ?? {}) as { readonly target?: unknown };
      const target = typeof args.target === 'string' ? args.target : 'unknown';
      return jsonrpcResult(message.id, {
        content: [{ type: 'text', text: `inspect:${target}=fixture-ok` }],
      });
    }
    default:
      // `notifications/initialized` and other notifications carry no id; the SDK
      // client expects a 202 Accepted with no body for notifications.
      return undefined;
  }
}

/** Serves a POST request: parse the body, dispatch the JSON-RPC method, respond. */
async function handlePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'parse error' } }));
    return;
  }
  const messages = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    const payload = handleRpc(message);
    if (payload === undefined) {
      // Notification: respond 202 Accepted with no body.
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(payload);
    return;
  }
  res.writeHead(202);
  res.end();
}

/** Handles one request end-to-end: auth check, method gate and JSON-RPC dispatch. */
async function serveOnce(
  req: IncomingMessage,
  res: ServerResponse,
  options: DemoHttpFixtureOptions,
): Promise<void> {
  if (options.expectedAuthorization !== undefined) {
    const auth = req.headers.authorization;
    if (auth !== options.expectedAuthorization) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'unauthorized' } }));
      return;
    }
  }
  if (req.method === 'GET') {
    // Stateless servers do not offer a standalone SSE stream; the SDK client
    // treats 405 as the expected signal that GET is unsupported.
    res.writeHead(405, { allow: 'POST' });
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' });
    res.end();
    return;
  }
  await handlePost(req, res);
}

/** Stops an HTTP server, tolerating double-close and already-closed sockets. */
function stopServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve(undefined));
  });
}

/**
 * Starts the loopback Streamable HTTP demo fixture server.
 *
 * The server is stateless: it never returns `mcp-session-id`, so the SDK client
 * transport answers each request with a direct JSON body and tolerates the `405`
 * the fixture returns for the optional GET SSE probe.
 */
export function startDemoHttpFixture(
  options: DemoHttpFixtureOptions = {},
): Promise<DemoHttpFixtureHandle> {
  const server = createServer((req, res) => {
    void serveOnce(req, res, options);
  });
  return new Promise<DemoHttpFixtureHandle>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => stopServer(server),
      });
    });
  });
}
