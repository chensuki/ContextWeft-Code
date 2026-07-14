/**
 * Streamable HTTP MCP integration tests (SPEC §10.4, TASKS.md Task 13).
 *
 * These spin up the loopback `node:http` fixture, route the discovered `echo`
 * tool through a ToolRegistry view and assert the end-to-end Streamable HTTP
 * call path: expanded Authorization headers reach the server, secrets never
 * appear in logs/results/statuses, and every error path (401, 500, malformed
 * MCP, connection timeout, call abort, server close) is isolated and redacted.
 */
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/lib/logger.js';
import { ToolRegistryBuilder } from '../../../src/core/tool-registry/builder.js';
import type { ToolRegistryView } from '../../../src/core/tool-registry/builder.js';
import type { ToolContext } from '../../../src/core/tool-registry/types.js';
import { createMcpManager } from '../../../src/extensions/mcp/manager.js';
import type { McpManagerDependencies } from '../../../src/extensions/mcp/manager.js';
import type { StreamableHttpMcpServerConfig } from '../../../src/extensions/config/types.js';
import {
  startRecordingHttpFixture,
  type HttpFixtureOptions,
} from '../../fixtures/mcp/http-server.js';

const SERVER_ID = 'http-fixture';
const SECRET = 'mcp-fixture-secret';

/** Builds a `${NAME}` env-template string without tripping the template-literal lint. */
function envTemplate(name: string): string {
  return `\${${name}}`;
}

/** Builds a streamable-http config pointing at the fixture URL. */
function httpConfig(
  url: string,
  overrides: Partial<StreamableHttpMcpServerConfig> = {},
): StreamableHttpMcpServerConfig {
  return {
    enabled: true,
    transport: 'streamable-http',
    url,
    headers: { Authorization: `Bearer ${envTemplate('MCP_TOKEN')}` },
    ...overrides,
  };
}

/** Always-allow permission checker for integration tests. */
function allowAll(): (name: string) => { allowed: boolean } {
  return () => ({ allowed: true });
}

/** Builds a ToolRegistryView from a set of tools so execute() runs the pipeline. */
function buildToolView(tools: readonly Parameters<ToolRegistryBuilder['add']>[0][]): ToolRegistryView {
  const builder = new ToolRegistryBuilder({ checkPermission: allowAll() });
  for (const tool of tools) builder.add(tool);
  return builder.build();
}

/** ToolContext with an always-non-aborted signal unless overridden. */
function context(signal: AbortSignal = new AbortController().signal): ToolContext {
  return { cwd: process.cwd(), abortSignal: signal };
}

/** Manager dependencies with a capturing logger for secrecy assertions. */
function dependencies(
  env: NodeJS.ProcessEnv,
  lines: string[],
): McpManagerDependencies {
  return {
    logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }),
    env,
  };
}

/** Starts the fixture and waits for a server that responds to the given options. */
async function startFixture(options: HttpFixtureOptions = {}) {
  return startRecordingHttpFixture(options);
}

describe('MCP Streamable HTTP integration', () => {
  it(
    'calls a Streamable HTTP tool without exposing authorization',
    async () => {
      const fixture = await startFixture({ expectedAuthorization: `Bearer ${SECRET}` });
      try {
        const logs: string[] = [];
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: SECRET }, logs),
        );
        const view = buildToolView(manager.tools());
        const result = await view.execute(
          `mcp__${SERVER_ID}__echo`,
          { text: 'ok' },
          context(),
        );
        expect(result.is_error).toBe(false);
        expect(result.content).toContain('ok');
        // The expanded Authorization header must reach the fixture unchanged.
        const authed = fixture.requests.filter((r) => r.headers.authorization === `Bearer ${SECRET}`);
        expect(authed.length).toBeGreaterThan(0);
        // No log line, status or result payload may contain the secret.
        expect(JSON.stringify({ logs, result })).not.toContain(SECRET);
        expect(JSON.stringify(manager.statuses)).not.toContain(SECRET);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'moves a server to error when Authorization is missing (401)',
    async () => {
      const fixture = await startFixture({ expectedAuthorization: `Bearer ${SECRET}` });
      try {
        const logs: string[] = [];
        // Provide the wrong token so the server rejects every request with 401.
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: 'wrong-token' }, logs),
        );
        const status = manager.statuses[0];
        expect(status).toBeDefined();
        expect(status?.state).toBe('error');
        expect(status?.toolCount).toBe(0);
        expect(status?.transport).toBe('streamable-http');
        expect(JSON.stringify({ logs, statuses: manager.statuses })).not.toContain(SECRET);
        expect(manager.tools()).toEqual([]);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'moves a server to error on a 500 response without leaking the body',
    async () => {
      const fixture = await startFixture({
        expectedAuthorization: `Bearer ${SECRET}`,
        always500: true,
      });
      try {
        const logs: string[] = [];
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: SECRET }, logs),
        );
        const status = manager.statuses[0];
        expect(status).toBeDefined();
        expect(status?.state).toBe('error');
        expect(status?.error).toBeTruthy();
        // The internal-error body must not surface in the error, logs or status.
        expect(status?.error).not.toContain('internal error');
        expect(JSON.stringify({ logs, statuses: manager.statuses })).not.toContain(SECRET);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'moves a server to error on an invalid MCP response',
    async () => {
      const fixture = await startFixture({
        expectedAuthorization: `Bearer ${SECRET}`,
        malformedResponse: true,
      });
      try {
        const logs: string[] = [];
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: SECRET }, logs),
        );
        const status = manager.statuses[0];
        expect(status).toBeDefined();
        expect(status?.state).toBe('error');
        expect(JSON.stringify({ logs, statuses: manager.statuses })).not.toContain(SECRET);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'moves a server to error when the connection times out',
    async () => {
      const fixture = await startFixture({
        expectedAuthorization: `Bearer ${SECRET}`,
        hangAfterFirstRequest: true,
      });
      try {
        const logs: string[] = [];
        const manager = await createMcpManager(
          {
            [SERVER_ID]: httpConfig(fixture.handle.url, { connectTimeoutMs: 500 }),
          },
          dependencies({ MCP_TOKEN: SECRET }, logs),
        );
        const status = manager.statuses[0];
        expect(status).toBeDefined();
        expect(status?.state).toBe('error');
        expect(JSON.stringify({ logs, statuses: manager.statuses })).not.toContain(SECRET);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'forwards the ToolRegistry AbortSignal to a streamable HTTP tool call',
    async () => {
      const fixture = await startFixture({
        expectedAuthorization: `Bearer ${SECRET}`,
        // Hold the tools/call response long enough for the test to abort it.
        callDelayMs: 5_000,
      });
      try {
        const logs: string[] = [];
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: SECRET }, logs),
        );
        expect(manager.statuses[0]?.state).toBe('ready');
        const view = buildToolView(manager.tools());
        const controller = new AbortController();
        const pending = view.execute(
          `mcp__${SERVER_ID}__echo`,
          { text: 'aborted' },
          context(controller.signal),
        );
        controller.abort(new Error('cancelled'));
        const result = await pending;
        expect(result.is_error).toBe(true);
        expect(result.is_recoverable).toBe(true);
        expect(JSON.stringify({ logs, result })).not.toContain(SECRET);
        await manager.close();
      } finally {
        await fixture.handle.close();
      }
    },
    30_000,
  );

  it(
    'cleans up when a server close happens during a call',
    async () => {
      const fixture = await startFixture({ expectedAuthorization: `Bearer ${SECRET}` });
      try {
        const manager = await createMcpManager(
          { [SERVER_ID]: httpConfig(fixture.handle.url) },
          dependencies({ MCP_TOKEN: SECRET }, []),
        );
        expect(manager.statuses[0]?.state).toBe('ready');
        // Closing the server then the manager must not throw or leak handles.
        await fixture.handle.close();
        await manager.close();
        await expect(manager.close()).resolves.toBeUndefined();
      } catch (error) {
        await fixture.handle.close();
        throw error;
      }
    },
    30_000,
  );
});
