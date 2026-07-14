/**
 * Loopback Streamable HTTP MCP server fixture for Task 13 tests (SPEC §10.4).
 *
 * This fixture speaks the MCP Streamable HTTP wire protocol directly over
 * `node:http` so the tests never depend on the SDK server transports (which
 * pull in `@hono/node-server`, an undeclared runtime dependency) or any other
 * web framework. It listens on a random loopback port and responds to JSON-RPC
 * `initialize` / `notifications/initialized` / `tools/list` / `tools/call`
 * requests with direct JSON (`application/json`) — the stateless response mode
 * the SDK client transport accepts when no `mcp-session-id` is set.
 *
 * The server is configurable to exercise the error paths Task 13 Step 4
 * requires: 401 (missing/invalid Authorization), 500 (server fault), malformed
 * MCP responses and connection hangups. The expanded Authorization header the
 * manager builds is compared here against `expectedAuthorization`; the secret
 * itself is never echoed back, only whether it matched, so logs/results cannot
 * leak it through the fixture.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** MCP protocol version the fixture advertises on `initialize`. */
const PROTOCOL_VERSION = '2025-11-25';

/** Options that shape the fixture's behavior for one test scenario. */
export interface HttpFixtureOptions {
  /**
   * When set, every request must carry an `Authorization` header exactly equal
   * to this value or the server responds `401`. Used to prove the manager
   * forwards expanded headers while keeping them out of logs/results.
   */
  readonly expectedAuthorization?: string;
  /** Respond `500` to every request after the auth check (server fault path). */
  readonly always500?: boolean;
  /** Return syntactically valid JSON that is not a JSON-RPC result (protocol path). */
  readonly malformedResponse?: boolean;
  /** Close the socket without any response once a request is received (timeout path). */
  readonly hangAfterFirstRequest?: boolean;
  /** Delay `tools/call` responses by this many ms so a call can be aborted mid-flight. */
  readonly callDelayMs?: number;
}

/** Handle to a running fixture, including the base URL clients should target. */
export interface HttpFixtureHandle {
  /** Base URL pointing at the loopback port (the single MCP endpoint). */
  readonly url: string;
  /** Stops the HTTP server; idempotent. */
  close(): Promise<void>;
}

/** Recorded request metadata exposed to tests for header-secrecy assertions. */
export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** A request listener that can record seen requests for later assertions. */
export interface RecordingHttpFixture {
  readonly handle: HttpFixtureHandle;
  /** Requests seen so far, in arrival order (bodies parsed as JSON when possible). */
  readonly requests: readonly RecordedRequest[];
}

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

/** Lowercases header names into a plain record for assertion convenience. */
function headerRecord(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

/** The single `echo` tool the fixture advertises and implements. */
const ECHO_TOOL = {
  name: 'echo',
  description: 'Echoes the provided text back to the caller.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
};

/** Builds the response body for one JSON-RPC request handled by the fixture. */
function handleRpc(
  body: unknown,
  callDelayMs: number | undefined,
): string | Promise<string> | undefined {
  if (body === undefined || typeof body !== 'object' || body === null) return undefined;
  const message = body as { readonly method?: unknown; readonly id?: unknown; readonly params?: unknown };
  switch (message.method) {
    case 'initialize':
      return jsonrpcResult(message.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'http-fixture', version: '0.1.0' },
      });
    case 'tools/list':
      return jsonrpcResult(message.id, { tools: [ECHO_TOOL] });
    case 'tools/call': {
      const params = (message.params ?? {}) as { readonly arguments?: unknown };
      const args = (params.arguments ?? {}) as { readonly text?: unknown };
      const text = typeof args.text === 'string' ? args.text : '';
      const payload = jsonrpcResult(message.id, { content: [{ type: 'text', text }] });
      // When a delay is configured, return a promise that resolves after it so a
      // test can abort the in-flight call before the response lands.
      if (callDelayMs !== undefined && callDelayMs > 0) {
        return new Promise<string>((resolve) => setTimeout(() => resolve(payload), callDelayMs));
      }
      return payload;
    }
    default:
      // `notifications/initialized` and other notifications carry no id; the SDK
      // client expects a 202 Accepted with no body for notifications.
      return undefined;
  }
}

/**
 * Starts the loopback Streamable HTTP fixture server.
 *
 * The server is stateless: it never returns `mcp-session-id`, so the SDK client
 * transport answers each request with a direct JSON body and tolerates the `405`
 * the fixture returns for the optional GET SSE probe. `recording` collects every
 * request seen so tests can assert header secrecy without trusting the response.
 */
export function startRecordingHttpFixture(options: HttpFixtureOptions = {}): Promise<RecordingHttpFixture> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    void serveOnce(req, res, options, requests);
  });
  return new Promise<RecordingHttpFixture>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        handle: {
          url: `http://127.0.0.1:${port}/mcp`,
          close: () => stopServer(server),
        },
        requests,
      });
    });
  });
}

/** Handles one request end-to-end: auth check, behavior flags and JSON-RPC dispatch. */
async function serveOnce(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpFixtureOptions,
  requests: RecordedRequest[],
): Promise<void> {
  if (options.hangAfterFirstRequest === true) {
    // Record then drop the socket so the client sees a connection reset/timeout.
    requests.push(await recordRequest(req));
    req.destroy();
    res.destroy();
    return;
  }
  if (options.expectedAuthorization !== undefined) {
    const auth = req.headers.authorization;
    if (auth !== options.expectedAuthorization) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'unauthorized' } }));
      requests.push(await recordRequest(req));
      return;
    }
  }
  if (options.always500 === true) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' } }));
    requests.push(await recordRequest(req));
    return;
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
  await handlePost(req, res, options, requests);
}

/** Records a request (parsing the body best-effort) for later assertions. */
async function recordRequest(req: IncomingMessage): Promise<RecordedRequest> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    body = undefined;
  }
  return { method: req.method ?? '', path: req.url ?? '', headers: headerRecord(req), body };
}

/** Serves a POST request: parse the body, dispatch the JSON-RPC method, respond. */
async function handlePost(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpFixtureOptions,
  requests: RecordedRequest[],
): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'parse error' } }));
    return;
  }
  requests.push({ method: req.method ?? '', path: req.url ?? '', headers: headerRecord(req), body });
  if (options.malformedResponse === true) {
    // Valid JSON, but not a JSON-RPC result; the SDK client rejects it.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ not: 'a valid mcp response' }));
    return;
  }
  const messages = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    const payload = handleRpc(message, options.callDelayMs);
    if (payload === undefined) {
      // Notification: respond 202 Accepted with no body.
      res.writeHead(202);
      res.end();
      return;
    }
    // `payload` may be a Promise (delayed tools/call); await then write once.
    const resolved = await Promise.resolve(payload);
    if (res.writableEnded) return;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(resolved);
    return;
  }
  res.writeHead(202);
  res.end();
}

/** Stops an HTTP server, tolerating double-close and already-closed sockets. */
function stopServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve(undefined));
  });
}
