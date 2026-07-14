import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistry } from '../../src/core/tool-registry/index.js';
import type { Tool } from '../../src/core/tool-registry/types.js';

function echoTool(run?: Tool['run']): Tool {
  return {
    spec: {
      name: 'Echo',
      description: 'Echoes a value.',
      inputSchema: z.object({ value: z.string() }),
      outputSchema: z.object({
        content: z.string(),
        is_error: z.boolean(),
        is_recoverable: z.boolean(),
        metadata: z.record(z.unknown()).optional(),
      }),
    },
    run:
      run ??
      (async (input) => ({
        content: (input as { value: string }).value,
        is_error: false,
        is_recoverable: false,
      })),
  };
}

const CONTEXT = { cwd: process.cwd(), abortSignal: new AbortController().signal };

describe('ToolRegistry', () => {
  it('registers tools and exposes LLM input schemas', () => {
    const registry = new ToolRegistry({ checkPermission: () => ({ allowed: true }) });
    registry.register(echoTool());

    expect(registry.getSchemas()).toEqual([
      {
        name: 'Echo',
        description: 'Echoes a value.',
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
          additionalProperties: false,
        },
      },
    ]);
  });

  it('rejects unknown tools and invalid input before execution', async () => {
    let calls = 0;
    const registry = new ToolRegistry({ checkPermission: () => ({ allowed: true }) });
    registry.register(
      echoTool(async () => {
        calls += 1;
        return { content: 'called', is_error: false, is_recoverable: false };
      }),
    );

    expect(await registry.execute('Missing', {}, CONTEXT)).toMatchObject({ is_error: true });
    expect(await registry.execute('Echo', { value: 1 }, CONTEXT)).toMatchObject({
      is_error: true,
      is_recoverable: true,
    });
    expect(calls).toBe(0);
  });

  it('applies permission checks before running a valid tool', async () => {
    const registry = new ToolRegistry({
      checkPermission: () => ({ allowed: false, reason: 'blocked by policy' }),
    });
    registry.register(echoTool());

    expect(await registry.execute('Echo', { value: 'x' }, CONTEXT)).toEqual({
      content: 'blocked by policy',
      is_error: true,
      is_recoverable: false,
    });
  });

  it('normalizes exceptions and enforces the registry deadline', async () => {
    const throwing = new ToolRegistry({ checkPermission: () => ({ allowed: true }) });
    throwing.register(echoTool(async () => Promise.reject(new Error('boom'))));
    expect(await throwing.execute('Echo', { value: 'x' }, CONTEXT)).toMatchObject({
      content: 'boom',
      is_error: true,
    });

    const timing = new ToolRegistry({
      defaultTimeoutMs: 10,
      checkPermission: () => ({ allowed: true }),
    });
    timing.register(
      echoTool(
        async (_input, context) =>
          new Promise((resolve) => {
            context.abortSignal.addEventListener('abort', () =>
              resolve({ content: 'aborted', is_error: true, is_recoverable: true }),
            );
          }),
      ),
    );

    expect(await timing.execute('Echo', { value: 'x' }, CONTEXT)).toMatchObject({
      is_error: true,
      is_recoverable: true,
    });
  });
});
