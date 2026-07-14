import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistryBuilder, type ToolRegistryView } from '../../src/core/tool-registry/index.js';
import type { Tool, ToolRegistryConfig } from '../../src/core/tool-registry/types.js';
import { createAjvValidator, createZodValidator } from '../../src/core/tool-registry/validator.js';
import { TOOL_RESULT_SCHEMA } from '../../src/tools/_utils.js';

function echoTool(run?: Tool['run']): Tool {
  return {
    spec: {
      name: 'Echo',
      description: 'Echoes a value.',
      input: createZodValidator(z.object({ value: z.string() })),
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'builtin',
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

function buildRegistry(
  tools: readonly Tool[],
  config: ToolRegistryConfig = { checkPermission: () => ({ allowed: true }) },
): ToolRegistryView {
  const builder = new ToolRegistryBuilder(config);
  for (const tool of tools) builder.add(tool);
  return builder.build();
}

describe('ToolRegistryView', () => {
  it('registers tools and exposes LLM input schemas', () => {
    const registry = buildRegistry([echoTool()]);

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
    const registry = buildRegistry([
      echoTool(async () => {
        calls += 1;
        return { content: 'called', is_error: false, is_recoverable: false };
      }),
    ]);

    expect(await registry.execute('Missing', {}, CONTEXT)).toMatchObject({ is_error: true });
    expect(await registry.execute('Echo', { value: 1 }, CONTEXT)).toMatchObject({
      is_error: true,
      is_recoverable: true,
    });
    expect(calls).toBe(0);
  });

  it('rejects invalid AJV tool input without running or exposing input values', async () => {
    let runs = 0;
    const secret = 'validator-secret-value';
    const registry = buildRegistry([
      {
        spec: {
          name: 'DynamicEcho',
          description: 'Echoes dynamic text.',
          input: createAjvValidator({
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          }),
          outputSchema: TOOL_RESULT_SCHEMA,
          source: 'mcp:demo',
        },
        async run() {
          runs += 1;
          return { content: 'called', is_error: false, is_recoverable: false };
        },
      },
    ]);

    const invalidType = await registry.execute('DynamicEcho', { text: 1 }, CONTEXT);
    const sensitiveInput = await registry.execute(
      'DynamicEcho',
      { text: { value: secret } },
      CONTEXT,
    );

    expect(invalidType).toMatchObject({ is_error: true, is_recoverable: true });
    expect(sensitiveInput.content).not.toContain(secret);
    expect(runs).toBe(0);
  });

  it('applies permission checks before running a valid tool', async () => {
    const registry = buildRegistry([echoTool()], {
      checkPermission: () => ({ allowed: false, reason: 'blocked by policy' }),
    });

    expect(await registry.execute('Echo', { value: 'x' }, CONTEXT)).toEqual({
      content: 'blocked by policy',
      is_error: true,
      is_recoverable: false,
    });
  });

  it('normalizes exceptions and enforces the registry deadline', async () => {
    const throwing = buildRegistry([echoTool(async () => Promise.reject(new Error('boom')))]);
    expect(await throwing.execute('Echo', { value: 'x' }, CONTEXT)).toMatchObject({
      content: 'boom',
      is_error: true,
    });

    const timing = buildRegistry(
      [
        echoTool(
          async (_input, context) =>
            new Promise((resolve) => {
              context.abortSignal.addEventListener('abort', () =>
                resolve({ content: 'aborted', is_error: true, is_recoverable: true }),
              );
            }),
        ),
      ],
      {
        defaultTimeoutMs: 10,
        checkPermission: () => ({ allowed: true }),
      },
    );

    expect(await timing.execute('Echo', { value: 'x' }, CONTEXT)).toMatchObject({
      is_error: true,
      is_recoverable: true,
    });
  });
});
