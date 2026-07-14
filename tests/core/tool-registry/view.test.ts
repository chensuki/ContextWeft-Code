import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistryBuilder } from '../../../src/core/tool-registry/index.js';
import type { Tool, ToolContext } from '../../../src/core/tool-registry/types.js';
import { createZodValidator } from '../../../src/core/tool-registry/validator.js';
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
});
