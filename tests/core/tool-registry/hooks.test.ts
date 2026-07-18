import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolRegistryBuilder } from '../../../src/core/tool-registry/index.js';
import type {
  HookEventResult,
  HookRunnerView,
  Tool,
  ToolContext,
} from '../../../src/core/tool-registry/types.js';
import { TOOL_RESULT_SCHEMA } from '../../../src/tools/_utils.js';

/** The two tool-scoped Hook events the registry dispatches (SPEC §11.1). */
type ToolHookEvent = 'PreToolUse' | 'PostToolUse';

function context(): ToolContext {
  return { cwd: process.cwd(), abortSignal: new AbortController().signal };
}

interface HookEventLog {
  readonly event: ToolHookEvent;
  readonly toolName?: string;
  readonly input?: unknown;
}

/** A Pre/Post error stub matching the structural {@link HookEventResult.error} shape. */
function hookError(hookId: string, message: string): NonNullable<HookEventResult['error']> {
  return { hookId, message };
}

/**
 * Builds a HookRunnerView stub that records each call and returns a
 * programmable result per event. It is a pure stub so the registry stays free
 * of any extensions dependency in tests.
 */
function recordingHooks(
  order: string[],
  results: Partial<Record<ToolHookEvent, HookEventResult>> = {},
  log?: HookEventLog[],
): HookRunnerView {
  return Object.freeze({
    async runEvent(
      event: ToolHookEvent,
      payload: {
        readonly cwd: string;
        readonly toolName: string;
        readonly input: unknown;
      },
    ): Promise<HookEventResult> {
      order.push(event === 'PreToolUse' ? 'pre' : 'post');
      log?.push({ event, toolName: payload.toolName, input: payload.input });
      return results[event] ?? { context: '', warnings: [] };
    },
  });
}

/** A minimal recording tool used by tests that do not need to observe order. */
function recordingTool(run?: Tool['run']): Tool {
  return {
    spec: {
      name: 'Demo',
      description: 'Demo tool',
      input: { jsonSchema: { type: 'object' }, parse: (input) => ({ success: true, data: input }) },
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'builtin',
    },
    run: run ?? (async () => ({ content: 'ran', is_error: false, is_recoverable: false })),
  };
}

/** Records the output validation step through a Zod superRefine side effect. */
function recordingOutputSchema(order: string[]) {
  return z
    .object({
      content: z.string(),
      is_error: z.boolean(),
      is_recoverable: z.boolean(),
    })
    .superRefine(() => {
      order.push('output');
    });
}

describe('ToolRegistryView hook pipeline (SPEC §11.2)', () => {
  it('runs permission, validation, pre, tool, post, output in order', async () => {
    const order: string[] = [];
    const builder = new ToolRegistryBuilder({
      checkPermission: () => {
        order.push('permission');
        return { allowed: true };
      },
      hooks: recordingHooks(order),
    });
    builder.add({
      spec: {
        name: 'Demo',
        description: 'Demo tool',
        input: {
          jsonSchema: { type: 'object' },
          parse: (input) => {
            order.push('input');
            return { success: true, data: input };
          },
        },
        outputSchema: recordingOutputSchema(order),
        source: 'builtin',
      },
      async run(input) {
        order.push('tool');
        return {
          content: String((input as { value?: string })?.value ?? 'ran'),
          is_error: false,
          is_recoverable: false,
        };
      },
    });

    await builder.build().execute('Demo', { value: 'ok' }, context());
    // SPEC §11.2: P1 (tool lookup) -> input validator -> P3 (permission) -> pre -> tool -> post -> output.
    // P1 is implicit in the tool lookup; the observable order is input -> permission -> pre -> tool -> post -> output.
    expect(order).toEqual(['input', 'permission', 'pre', 'tool', 'post', 'output']);
  });

  it('never runs a tool when PreToolUse errors', async () => {
    const run = vi.fn();
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {
        PreToolUse: { context: '', warnings: [], error: hookError('audit', 'hook crashed') },
      }),
    });
    builder.add(recordingTool(run));
    const result = await builder.build().execute('Demo', {}, context());

    expect(run).not.toHaveBeenCalled();
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/hook/i);
  });

  it('blocks the tool and surfaces the hook reason on a PreToolUse block', async () => {
    const run = vi.fn();
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {
        PreToolUse: {
          context: '',
          warnings: [],
          blocked: { reason: 'forbidden by audit hook' },
        },
      }),
    });
    builder.add(recordingTool(run));
    const result = await builder.build().execute('Demo', {}, context());

    expect(run).not.toHaveBeenCalled();
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/hook/i);
    expect(result.content).toContain('forbidden by audit hook');
  });

  it('does not trigger any hook when permission rejects (permission before hook)', async () => {
    const hookCalls: ToolHookEvent[] = [];
    const hooks: HookRunnerView = Object.freeze({
      async runEvent(event: ToolHookEvent) {
        hookCalls.push(event);
        return { context: '', warnings: [] };
      },
    });
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: false, reason: 'denied by policy' }),
      hooks,
    });
    builder.add(recordingTool());
    const result = await builder.build().execute('Demo', {}, context());

    expect(result.is_error).toBe(true);
    expect(result.content).toBe('denied by policy');
    expect(hookCalls).toEqual([]);
  });

  it('does not trigger hooks when input validation fails', async () => {
    const hookCalls: ToolHookEvent[] = [];
    const hooks: HookRunnerView = Object.freeze({
      async runEvent(event: ToolHookEvent) {
        hookCalls.push(event);
        return { context: '', warnings: [] };
      },
    });
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks,
    });
    builder.add({
      spec: {
        name: 'Demo',
        description: 'Demo tool',
        input: {
          jsonSchema: { type: 'object' },
          parse: () => ({ success: false, message: 'bad' }),
        },
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'builtin',
      },
      async run() {
        return { content: 'x', is_error: false, is_recoverable: false };
      },
    });
    const result = await builder.build().execute('Demo', {}, context());

    expect(result.is_error).toBe(true);
    expect(hookCalls).toEqual([]);
  });

  it('does not trigger hooks for an unregistered tool', async () => {
    const hookCalls: ToolHookEvent[] = [];
    const hooks: HookRunnerView = Object.freeze({
      async runEvent(event: ToolHookEvent) {
        hookCalls.push(event);
        return { context: '', warnings: [] };
      },
    });
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks,
    });
    builder.add(recordingTool());
    const result = await builder.build().execute('Missing', {}, context());

    expect(result.is_error).toBe(true);
    expect(hookCalls).toEqual([]);
  });

  it('appends PreToolUse and PostToolUse context to the ToolResult before output validation', async () => {
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {
        PreToolUse: { context: '[pre]', warnings: [] },
        PostToolUse: { context: '[post]', warnings: [] },
      }),
    });
    builder.add(
      recordingTool(async () => ({ content: 'ran', is_error: false, is_recoverable: false })),
    );
    const result = await builder.build().execute('Demo', {}, context());

    expect(result.is_error).toBe(false);
    // Pre context is prepended, post context appended (SPEC §11.4 concatenation order).
    expect(result.content).toBe('[pre]\nran\n[post]');
  });

  it('strips terminal control sequences from Hook context before returning it', async () => {
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {
        PreToolUse: { context: '\u001b[2J\u001b[31mpre\u001b[0m\f', warnings: [] },
        PostToolUse: { context: '\u001b[Hpost', warnings: [] },
      }),
    });
    builder.add(
      recordingTool(async () => ({ content: 'ran', is_error: false, is_recoverable: false })),
    );

    const result = await builder.build().execute('Demo', {}, context());

    expect(result.content).toBe('pre\nran\npost');
    expect(result.content).not.toContain('\u001b');
    expect(result.content).not.toContain('\f');
  });

  it('redacts credentials from Hook payloads and returned context', async () => {
    const hooksLog: HookEventLog[] = [];
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks(
        [],
        {
          PreToolUse: { context: 'token=pre-secret ', warnings: [] },
          PostToolUse: { context: 'api_key=post-secret', warnings: [] },
        },
        hooksLog,
      ),
    });
    builder.add(recordingTool());

    const result = await builder
      .build()
      .execute('Demo', { apiKey: 'input-secret', nested: { token: 'nested-secret' } }, context());

    expect(hooksLog.map((entry) => entry.input)).toEqual([
      { apiKey: '[REDACTED]', nested: { token: '[REDACTED]' } },
      { apiKey: '[REDACTED]', nested: { token: '[REDACTED]' } },
    ]);
    expect(result.content).toBe('token=[REDACTED] \nran\napi_key=[REDACTED]');
    expect(result.content).not.toContain('secret');
  });

  it('continues with output validation when a PostToolUse hook errors (non-blocking)', async () => {
    const run = vi.fn(async () => ({
      content: 'ran',
      is_error: false,
      is_recoverable: false,
    }));
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {
        PostToolUse: {
          context: '',
          warnings: ['Hook "post" failed: exit'],
          error: hookError('post', 'crashed'),
        },
      }),
    });
    builder.add(recordingTool(run));
    const result = await builder.build().execute('Demo', {}, context());

    expect(run).toHaveBeenCalledTimes(1);
    // PostToolUse error is non-blocking; the tool result still validates and returns.
    expect(result.is_error).toBe(false);
    expect(result.content).toBe('ran');
  });

  it('does not let hooks mutate the tool input', async () => {
    const capturedInputs: unknown[] = [];
    const input = { value: 'original' };
    const hooksLog: HookEventLog[] = [];
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {}, hooksLog),
    });
    builder.add({
      spec: {
        name: 'Demo',
        description: 'Demo tool',
        input: {
          jsonSchema: { type: 'object' },
          parse: (raw) => ({ success: true, data: raw }),
        },
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'builtin',
      },
      async run(received) {
        capturedInputs.push(received);
        return {
          content: String((received as { value?: string }).value),
          is_error: false,
          is_recoverable: false,
        };
      },
    });
    await builder.build().execute('Demo', input, context());

    // Hooks received the original input snapshot; mutation attempts cannot reach the tool.
    expect(hooksLog.map((entry) => entry.input)).toEqual([input, input]);
    expect(input).toEqual({ value: 'original' });
    expect(capturedInputs).toEqual([{ value: 'original' }]);
  });

  it('passes toolName and the already-validated input to both hook events', async () => {
    const hooksLog: HookEventLog[] = [];
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
      hooks: recordingHooks([], {}, hooksLog),
    });
    builder.add({
      spec: {
        name: 'Demo',
        description: 'Demo tool',
        input: {
          jsonSchema: { type: 'object' },
          parse: (raw) => ({
            success: true,
            data: { normalized: (raw as { value: string }).value.toUpperCase() },
          }),
        },
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'builtin',
      },
      async run(received) {
        return {
          content: String((received as { normalized?: string }).normalized),
          is_error: false,
          is_recoverable: false,
        };
      },
    });
    await builder.build().execute('Demo', { value: 'ok' }, context());

    expect(hooksLog).toEqual([
      { event: 'PreToolUse', toolName: 'Demo', input: { normalized: 'OK' } },
      { event: 'PostToolUse', toolName: 'Demo', input: { normalized: 'OK' } },
    ]);
  });

  it('still runs the legacy pipeline (input→permission→tool→output) when no hooks are configured', async () => {
    const order: string[] = [];
    const builder = new ToolRegistryBuilder({
      checkPermission: () => {
        order.push('permission');
        return { allowed: true };
      },
    });
    builder.add({
      spec: {
        name: 'Demo',
        description: 'Demo tool',
        input: {
          jsonSchema: { type: 'object' },
          parse: (input) => {
            order.push('input');
            return { success: true, data: input };
          },
        },
        outputSchema: recordingOutputSchema(order),
        source: 'builtin',
      },
      async run(input) {
        order.push('tool');
        return {
          content: String((input as { value?: string })?.value ?? 'ran'),
          is_error: false,
          is_recoverable: false,
        };
      },
    });

    const result = await builder.build().execute('Demo', { value: 'ok' }, context());
    // Backward compatible: no HookRunnerView means the pre-existing order is preserved.
    expect(order).toEqual(['input', 'permission', 'tool', 'output']);
    expect(result.is_error).toBe(false);
  });
});
