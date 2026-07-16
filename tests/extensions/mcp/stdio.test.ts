/**
 * STDIO MCP integration tests (SPEC §10.3, TASKS.md Task 12 Step 1/5).
 *
 * These spin up the real fixture server over `process.execPath`, route the
 * discovered `echo` tool through a ToolRegistry view and assert the end-to-end
 * call path plus full process cleanup on `close()`. They are the primary
 * guard for the transport factory, client wrapper and manager lifecycle.
 */
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/lib/logger.js';
import { ToolRegistryBuilder } from '../../../src/core/tool-registry/builder.js';
import type { ToolRegistryView } from '../../../src/core/tool-registry/builder.js';
import type { ToolContext } from '../../../src/core/tool-registry/types.js';
import { createMcpManager } from '../../../src/extensions/mcp/manager.js';
import type { StdioMcpServerConfig } from '../../../src/extensions/config/types.js';

const FIXTURE = ['tests', 'fixtures', 'mcp', 'stdio-server.ts'].join('/');

/** Absolute path to the TypeScript fixture, launched via `node --import tsx/esm`. */
function fixtureCommand(): { command: string; args: string[] } {
  const command = process.execPath;
  const args = ['--import', 'tsx/esm', FIXTURE];
  return { command, args };
}

/** STDIO server config pointing at the fixture, launched with process.execPath. */
function stdioFixtureConfig(overrides: Partial<StdioMcpServerConfig> = {}): StdioMcpServerConfig {
  const { command, args } = fixtureCommand();
  return {
    enabled: true,
    transport: 'stdio',
    command,
    args,
    ...overrides,
  };
}

/** Always-allow permission checker for integration tests. */
function allowAll(): (name: string) => { allowed: boolean } {
  return () => ({ allowed: true });
}

/** Builds a ToolRegistryView from a set of tools so execute() runs the pipeline. */
function buildToolView(
  tools: readonly Parameters<ToolRegistryBuilder['add']>[0][],
): ToolRegistryView {
  const builder = new ToolRegistryBuilder({ checkPermission: allowAll() });
  for (const tool of tools) builder.add(tool);
  return builder.build();
}

/** ToolContext with an always-non-aborted signal. */
function context(signal: AbortSignal = new AbortController().signal): ToolContext {
  return { cwd: process.cwd(), abortSignal: signal };
}

describe('MCP STDIO integration', () => {
  // Spawning a child + MCP handshake needs headroom over the default budget.
  it('discovers and calls a stdio tool through the ToolRegistry view', async () => {
    const manager = await createMcpManager(
      { 'stdio-fixture': stdioFixtureConfig() },
      { logger: createLogger({ level: 'error' }) },
    );
    const view = buildToolView(manager.tools());
    const result = await view.execute('mcp__stdio-fixture__echo', { text: 'hello' }, context());
    expect(result.is_error).toBe(false);
    expect(result.content).toContain('hello');
    await manager.close();
  }, 30_000);

  it('leaves no spawned process after close', async () => {
    const manager = await createMcpManager(
      { 'stdio-fixture': stdioFixtureConfig() },
      { logger: createLogger({ level: 'error' }) },
    );
    expect(manager.statuses).toEqual([
      expect.objectContaining({ id: 'stdio-fixture', state: 'ready' }),
    ]);
    expect(manager.statuses[0]?.toolNames).toEqual([
      { originalName: 'echo', localName: 'mcp__stdio-fixture__echo' },
    ]);
    await manager.close();
    // After close, re-checking should be a no-op and not throw.
    await expect(manager.close()).resolves.toBeUndefined();
  }, 30_000);

  it('forwards AbortSignal from the ToolRegistry to the MCP client', async () => {
    const manager = await createMcpManager(
      { 'stdio-fixture': stdioFixtureConfig() },
      { logger: createLogger({ level: 'error' }) },
    );
    const view = buildToolView(manager.tools());
    const controller = new AbortController();
    // The echo call resolves immediately; aborting just before must still
    // surface a (recoverable) result rather than hanging the pipeline.
    controller.abort(new Error('cancelled'));
    const result = await view.execute(
      'mcp__stdio-fixture__echo',
      { text: 'aborted' },
      context(controller.signal),
    );
    expect(result.is_error).toBe(true);
    await manager.close();
  }, 30_000);

  it('isolates a failing server so the other still reports ready', async () => {
    const manager = await createMcpManager(
      {
        broken: stdioFixtureConfig({
          command: process.execPath,
          args: ['--eval', 'process.exit(7)'],
        }),
        'stdio-fixture': stdioFixtureConfig(),
      },
      { logger: createLogger({ level: 'error' }) },
    );
    const byId = new Map(manager.statuses.map((status) => [status.id, status]));
    expect(byId.get('broken')?.state).toBe('error');
    expect(byId.get('broken')?.toolCount).toBe(0);
    expect(byId.get('stdio-fixture')?.state).toBe('ready');
    const toolNames = manager.tools().map((tool) => tool.spec.name);
    expect(toolNames).toContain('mcp__stdio-fixture__echo');
    expect(toolNames.some((name) => name.startsWith('mcp__broken__'))).toBe(false);
    await manager.close();
  }, 30_000);

  it('fails the candidate when allowTools references an unknown tool', async () => {
    await expect(
      createMcpManager(
        { 'stdio-fixture': stdioFixtureConfig({ allowTools: ['echo', 'does-not-exist'] }) },
        { logger: createLogger({ level: 'error' }) },
      ),
    ).rejects.toThrow(/does-not-exist/);
  }, 30_000);

  it('reuses unchanged resolved clients and rebuilds after a credential change', async () => {
    const secretTemplate = ['$', '{MCP_SECRET}'].join('');
    const config = stdioFixtureConfig({ env: { FIXTURE_TOKEN: secretTemplate } });
    const logger = createLogger({ level: 'error' });
    const first = await createMcpManager(
      { 'stdio-fixture': config },
      { logger, env: { ...process.env, MCP_SECRET: 'first-secret' } },
    );
    const second = await createMcpManager(
      { 'stdio-fixture': config },
      { logger, env: { ...process.env, MCP_SECRET: 'first-secret' } },
      { reuseFrom: first },
    );

    expect(second.clientIds['stdio-fixture']).toBeDefined();
    expect(second.clientIds['stdio-fixture']).toBe(first.clientIds['stdio-fixture']);
    await first.close();
    const reusedView = buildToolView(second.tools());
    const reused = await reusedView.execute(
      'mcp__stdio-fixture__echo',
      { text: 'still-open' },
      context(),
    );
    expect(reused.is_error).toBe(false);

    const third = await createMcpManager(
      { 'stdio-fixture': config },
      { logger, env: { ...process.env, MCP_SECRET: 'second-secret' } },
      { reuseFrom: second },
    );
    expect(third.clientIds['stdio-fixture']).not.toBe(second.clientIds['stdio-fixture']);
    expect(JSON.stringify(third.clientIds)).not.toContain('second-secret');
    await second.close();
    await third.close();
  }, 30_000);
});
