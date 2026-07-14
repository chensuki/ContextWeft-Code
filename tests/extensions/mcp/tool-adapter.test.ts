import { describe, expect, it } from 'vitest';
import { createMcpTool } from '../../../src/extensions/mcp/tool-adapter.js';
import { buildToolNameMap, toLocalToolName } from '../../../src/extensions/mcp/tool-name.js';
import type {
  McpCallResult,
  McpToolCaller,
  McpToolDefinition,
} from '../../../src/extensions/mcp/types.js';
import type { ToolContext } from '../../../src/core/tool-registry/types.js';

const SERVER_ID = 'github';

/** Minimal ToolContext with an always-non-aborted signal. */
function context(signal: AbortSignal = new AbortController().signal): ToolContext {
  return { cwd: process.cwd(), abortSignal: signal };
}

const DEFAULT_INPUT_SCHEMA: McpToolDefinition['inputSchema'] = {
  type: 'object',
  properties: { query: { type: 'string' } },
  required: ['query'],
};

/** Builds a basic text-only tool definition with optional overrides. */
function definition(overrides: Partial<McpToolDefinition> = {}): McpToolDefinition {
  return {
    name: overrides.name ?? 'search',
    description: overrides.description ?? 'Search repository',
    inputSchema: overrides.inputSchema ?? DEFAULT_INPUT_SCHEMA,
  };
}

describe('toLocalToolName', () => {
  it('namespaces a valid short tool name directly', () => {
    expect(toLocalToolName(SERVER_ID, 'search')).toBe('mcp__github__search');
  });

  it('appends a stable SHA-256 suffix for over-long names', () => {
    const local = toLocalToolName(SERVER_ID, 'name with spaces'.repeat(8));
    expect(local).toMatch(/^mcp__github__[a-z0-9_-]+__[a-f0-9]{8}$/);
    // Total length stays within the tool-name cap.
    expect(local.length).toBeLessThanOrEqual(64);
    // Re-running must be deterministic.
    expect(toLocalToolName(SERVER_ID, 'name with spaces'.repeat(8))).toBe(local);
  });

  it('keeps a different suffix for distinct long tool names', () => {
    const a = toLocalToolName(SERVER_ID, 'a name with spaces'.repeat(8));
    const b = toLocalToolName(SERVER_ID, 'b name with spaces'.repeat(8));
    expect(a).not.toBe(b);
  });

  it('sanitizes names with disallowed characters', () => {
    const local = toLocalToolName(SERVER_ID, 'tool.with.dots');
    expect(local).toMatch(/^mcp__github__[a-z0-9_-]+$/);
  });
});

describe('buildToolNameMap', () => {
  it('maps original names to local names and rejects duplicate original names', () => {
    expect(() =>
      buildToolNameMap(SERVER_ID, [definition({ name: 'search' }), definition({ name: 'search' })]),
    ).toThrow(/collision/i);
  });

  it('keeps distinct sanitized prefixes distinct via the SHA-256 suffix', () => {
    // Two long names whose sanitized prefixes diverge must never collide.
    const first = 'name with spaces'.repeat(8);
    const second = 'b name with spaces'.repeat(8);
    const map = buildToolNameMap(SERVER_ID, [
      definition({ name: first }),
      definition({ name: second }),
    ]);
    const locals = [...map.values()].map((entry) => entry.localName);
    expect(new Set(locals).size).toBe(locals.length);
  });

  it('produces a map without tool schema or input payloads', () => {
    const map = buildToolNameMap(SERVER_ID, [
      definition({ name: 'search', description: 'secret description body' }),
    ]);
    const snapshot = JSON.stringify([...map.entries()]);
    expect(snapshot).not.toContain('secret description body');
    expect(snapshot).not.toContain('inputSchema');
    expect(map.get('search')).toEqual({
      originalName: 'search',
      localName: 'mcp__github__search',
    });
  });
});

describe('createMcpTool', () => {
  it('sets the mcp:<serverId> source and exposes the input schema', () => {
    const tool = createMcpTool(SERVER_ID, definition(), () =>
      Promise.resolve({ content: [{ type: 'text', text: 'ok' }] }),
    );
    expect(tool.spec.source).toBe('mcp:github');
    expect(tool.spec.name).toBe('mcp__github__search');
    expect(tool.spec.input.jsonSchema).toMatchObject({ type: 'object' });
  });

  it('invokes the caller with parsed input and forwards the AbortSignal', async () => {
    let received: { input: unknown; aborted: boolean } | undefined;
    const caller: McpToolCaller = (input, signal) => {
      received = { input, aborted: signal.aborted };
      return Promise.resolve({ content: [{ type: 'text', text: 'ran' }] });
    };
    const controller = new AbortController();
    const tool = createMcpTool(SERVER_ID, definition(), caller);
    const result = await tool.run({ query: 'q' }, context(controller.signal));
    expect(received?.input).toEqual({ query: 'q' });
    expect(received?.aborted).toBe(false);
    expect(result.content).toContain('ran');
    expect(result.is_error).toBe(false);
  });

  it('rejects AJV-invalid input before invoking the caller', async () => {
    let calls = 0;
    const caller: McpToolCaller = () => {
      calls += 1;
      return Promise.resolve({ content: [] } as McpCallResult);
    };
    const tool = createMcpTool(SERVER_ID, definition(), caller);
    const result = await tool.run({ query: 123 }, context());
    expect(calls).toBe(0);
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(true);
  });

  it('propagates AbortSignal abort to the caller', async () => {
    const controller = new AbortController();
    let observedAbort = false;
    const caller: McpToolCaller = (_input, signal) => {
      return new Promise((resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            observedAbort = true;
            reject(new Error('aborted by caller'));
          },
          { once: true },
        );
        // Hold the promise until aborted.
        setTimeout(() => resolve({ content: [] }), 5000);
      });
    };
    const tool = createMcpTool(SERVER_ID, definition(), caller);
    const pending = tool.run({ query: 'q' }, context(controller.signal));
    controller.abort(new Error('cancelled'));
    const result = await pending;
    expect(observedAbort).toBe(true);
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(true);
  });

  it('normalizes MCP isError into a non-recoverable tool error', async () => {
    const caller: McpToolCaller = () =>
      Promise.resolve({
        isError: true,
        content: [{ type: 'text', text: 'no access' }],
      });
    const tool = createMcpTool(SERVER_ID, definition(), caller);
    const result = await tool.run({ query: 'q' }, context());
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(false);
    expect(result.content).toContain('no access');
  });

  it('maps caller exceptions to recoverable tool results', async () => {
    const caller: McpToolCaller = () => Promise.reject(new Error('boom'));
    const tool = createMcpTool(SERVER_ID, definition(), caller);
    const result = await tool.run({ query: 'q' }, context());
    expect(result.is_error).toBe(true);
    expect(result.is_recoverable).toBe(true);
    expect(result.content).toContain('boom');
  });
});
