import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistryBuilder } from '../../../src/core/tool-registry/index.js';
import type {
  Tool,
  ToolContext,
  ToolRegistryConfig,
} from '../../../src/core/tool-registry/types.js';
import {
  createAjvValidator,
  createZodValidator,
  type ToolInputValidator,
} from '../../../src/core/tool-registry/validator.js';
import { TOOL_RESULT_SCHEMA } from '../../../src/tools/_utils.js';

function tool(
  name: string,
  source: Tool['spec']['source'] = 'builtin',
  description = `${name} tool`,
): Tool {
  return {
    spec: {
      name,
      description,
      input: createZodValidator(z.object({})),
      outputSchema: TOOL_RESULT_SCHEMA,
      source,
    },
    async run() {
      return { content: name, is_error: false, is_recoverable: false };
    },
  };
}

function context(): ToolContext {
  return { cwd: process.cwd(), abortSignal: new AbortController().signal };
}

function mutableTool(): { readonly value: Tool; readonly validator: ToolInputValidator } {
  const validator = {
    jsonSchema: { type: 'object', title: 'Original input' },
    parse: () => ({ success: true, data: 'validated' }) as const,
  } satisfies ToolInputValidator;
  return {
    validator,
    value: {
      spec: {
        name: 'Mutable',
        description: 'Original description',
        input: validator,
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'builtin',
      },
      async run(input) {
        return { content: String(input), is_error: false, is_recoverable: false };
      },
    },
  };
}

function build(toolValue: Tool, config?: ToolRegistryConfig) {
  const builder = new ToolRegistryBuilder(config ?? { checkPermission: () => ({ allowed: true }) });
  builder.add(toolValue);
  return builder.build();
}

describe('ToolRegistryView', () => {
  it('keeps an old view immutable when a new view adds a tool', async () => {
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    });
    builder.add(tool('One'));
    const first = builder.build();
    builder.add(tool('Two'));
    const second = builder.build();

    expect(first.getSchemas().map((entry) => entry.name)).toEqual(['One']);
    expect(second.getSchemas().map((entry) => entry.name)).toEqual(['One', 'Two']);
    expect((await first.execute('Two', {}, context())).content).toMatch(/not registered/i);
  });

  it('reports both sources for duplicate names without leaking tool details', () => {
    const secret = 'duplicate-secret-value';
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    });
    builder.add(tool('Echo', 'builtin', secret));

    let message = '';
    try {
      builder.add(tool('Echo', 'mcp:demo', secret));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('builtin');
    expect(message).toContain('mcp:demo');
    expect(message).not.toContain(secret);
  });

  it('does not let callers mutate schema data retained by a view', () => {
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    });
    builder.add(tool('Echo'));
    const view = builder.build();
    const schemas = view.getSchemas();
    const first = schemas[0];

    expect(first).toBeDefined();
    if (first === undefined) return;
    Reflect.set(first.inputSchema, 'type', 'array');
    Reflect.set(schemas, 0, { ...first, name: 'Changed' });

    expect(view.getSchemas()).toEqual([
      {
        name: 'Echo',
        description: 'Echo tool',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
    ]);
  });

  it('isolates schema metadata from tool and validator mutations', () => {
    const original = mutableTool();
    const view = build(original.value);

    Reflect.set(original.value.spec, 'name', 'Changed');
    Reflect.set(original.value.spec, 'description', 'Changed description');
    Reflect.set(original.validator.jsonSchema, 'title', 'Changed input');
    expect(view.getSchemas()).toEqual([
      {
        name: 'Mutable',
        description: 'Original description',
        inputSchema: { type: 'object', title: 'Original input' },
      },
    ]);
  });

  it('captures the tool run function at build time', async () => {
    const original = mutableTool();
    const view = build(original.value);

    Reflect.set(original.value, 'run', async () => ({
      content: 'changed run',
      is_error: false,
      is_recoverable: false,
    }));

    expect(await view.execute('Mutable', {}, context())).toMatchObject({ content: 'validated' });
  });

  it('captures the input parse function at build time', async () => {
    const original = mutableTool();
    const view = build(original.value);

    Reflect.set(original.validator, 'parse', () => ({ success: false, message: 'changed parse' }));

    expect(await view.execute('Mutable', {}, context())).toMatchObject({ content: 'validated' });
  });

  it('captures the output parse function at build time', async () => {
    const original = mutableTool();
    const view = build(original.value);

    Reflect.set(original.value.spec, 'outputSchema', z.never());

    expect(await view.execute('Mutable', {}, context())).toMatchObject({ content: 'validated' });
  });

  it('captures the permission checker at build time', async () => {
    const config: ToolRegistryConfig = {
      checkPermission: () => ({ allowed: true }),
    };
    const view = build(mutableTool().value, config);

    Reflect.set(config, 'checkPermission', () => ({ allowed: false, reason: 'changed policy' }));

    expect(await view.execute('Mutable', {}, context())).toMatchObject({ content: 'validated' });
  });

  it('captures the resolved default timeout at build time', async () => {
    const config: ToolRegistryConfig = {
      checkPermission: () => ({ allowed: true }),
    };
    const delayedTool = tool('Delayed');
    Reflect.set(delayedTool, 'run', async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { content: 'original', is_error: false, is_recoverable: false };
    });
    const builder = new ToolRegistryBuilder(config);
    builder.add(delayedTool);
    const view = builder.build();

    Reflect.set(config, 'defaultTimeoutMs', 1);

    expect(await view.execute('Delayed', {}, context())).toEqual({
      content: 'original',
      is_error: false,
      is_recoverable: false,
    });
  });

  it('copies the original JSON schema supplied to an AJV validator', () => {
    const schema = {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    };
    const dynamicTool: Tool = {
      spec: {
        name: 'Dynamic',
        description: 'Dynamic input',
        input: createAjvValidator(schema),
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'mcp:demo',
      },
      async run() {
        return { content: 'ok', is_error: false, is_recoverable: false };
      },
    };
    const builder = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    });
    builder.add(dynamicTool);
    const view = builder.build();

    Reflect.set(schema, 'type', 'array');
    Reflect.set(schema.properties.value, 'type', 'number');

    expect(view.getSchemas()[0]?.inputSchema).toEqual({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });
  });

  it('rejects unknown and invalid inputs before permission or run', async () => {
    let parseCalls = 0;
    let permissionCalls = 0;
    let runCalls = 0;
    const invalidTool: Tool = {
      spec: {
        name: 'Invalid',
        description: 'Rejects input',
        input: {
          jsonSchema: { type: 'object' },
          parse() {
            parseCalls += 1;
            return { success: false, message: 'invalid' };
          },
        },
        outputSchema: TOOL_RESULT_SCHEMA,
        source: 'builtin',
      },
      async run() {
        runCalls += 1;
        return { content: 'unexpected', is_error: false, is_recoverable: false };
      },
    };
    const builder = new ToolRegistryBuilder({
      checkPermission: () => {
        permissionCalls += 1;
        return { allowed: true };
      },
    });
    builder.add(invalidTool);
    const view = builder.build();

    expect(await view.execute('Missing', {}, context())).toMatchObject({ is_error: true });
    expect({ parseCalls, permissionCalls, runCalls }).toEqual({
      parseCalls: 0,
      permissionCalls: 0,
      runCalls: 0,
    });

    expect(await view.execute('Invalid', {}, context())).toMatchObject({ is_error: true });
    expect({ parseCalls, permissionCalls, runCalls }).toEqual({
      parseCalls: 1,
      permissionCalls: 0,
      runCalls: 0,
    });
  });
});
