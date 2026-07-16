/**
 * MCP manager unit tests (SPEC §10.2, §10.3, TASKS.md Task 12 Step 5).
 *
 * Covers the deterministic parts of the manager that do not require a live
 * server: the allow/deny filter matrix (deny wins, missing references fail),
 * state projection and statuses ordering. The failure-isolation and cleanup
 * behaviors that need a real child process live in `stdio.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  filterMcpTools,
  McpToolFilterError,
  redactMcpStatusError,
} from '../../../src/extensions/mcp/manager.js';
import type { McpToolDefinition } from '../../../src/extensions/mcp/types.js';

const SERVER_ID = 'demo';

/** Two synthetic tool definitions used across the filter matrix. */
function definitions(names: readonly string[]): McpToolDefinition[] {
  return names.map((name) => ({
    name,
    inputSchema: { type: 'object' as const, properties: {} },
  }));
}

describe('filterMcpTools', () => {
  it('keeps all discovered tools when neither allow nor deny is configured', () => {
    const result = filterMcpTools(SERVER_ID, definitions(['echo', 'ping']), undefined, undefined);
    expect('kept' in result && result.kept.map((tool) => tool.name)).toEqual(['echo', 'ping']);
  });

  it('keeps only allow-listed tools', () => {
    const result = filterMcpTools(
      SERVER_ID,
      definitions(['echo', 'ping', 'drop']),
      ['echo', 'ping'],
      undefined,
    );
    expect('kept' in result && result.kept.map((tool) => tool.name)).toEqual(['echo', 'ping']);
  });

  it('makes denyTools win over allowTools', () => {
    const result = filterMcpTools(
      SERVER_ID,
      definitions(['echo', 'ping']),
      ['echo', 'ping'],
      ['ping'],
    );
    expect('kept' in result && result.kept.map((tool) => tool.name)).toEqual(['echo']);
  });

  it('removes denied tools even without an allow list', () => {
    const result = filterMcpTools(SERVER_ID, definitions(['echo', 'ping']), undefined, ['ping']);
    expect('kept' in result && result.kept.map((tool) => tool.name)).toEqual(['echo']);
  });

  it('fails when allowTools references a non-existent tool', () => {
    const result = filterMcpTools(SERVER_ID, definitions(['echo']), ['echo', 'ghost'], undefined);
    expect('error' in result).toBe(true);
    const error = result as { error: McpToolFilterError };
    expect(error.error).toBeInstanceOf(McpToolFilterError);
    expect(error.error.kind).toBe('allowTools');
    expect(error.error.missing).toEqual(['ghost']);
    expect(error.error.message).toContain('ghost');
  });

  it('fails when denyTools references a non-existent tool', () => {
    const result = filterMcpTools(SERVER_ID, definitions(['echo']), undefined, ['ghost']);
    expect('error' in result).toBe(true);
    const error = result as { error: McpToolFilterError };
    expect(error.error.kind).toBe('denyTools');
    expect(error.error.missing).toEqual(['ghost']);
  });
});

describe('MCP status redaction', () => {
  it('redacts a credential-bearing error at the public status boundary', () => {
    const error = redactMcpStatusError('Authorization: Bearer server-secret');

    expect(error).toContain('[REDACTED]');
    expect(error).not.toContain('server-secret');
  });
});
