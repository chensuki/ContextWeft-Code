import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Message } from '../../src/core/types.js';
import { toAnthropicMessages } from '../../src/llm/format.js';
import { toLlmJsonSchema } from '../../src/llm/schema.js';

describe('toLlmJsonSchema', () => {
  it('converts a Zod object into an inline JSON schema', () => {
    const result = toLlmJsonSchema(
      z.object({ file_path: z.string(), limit: z.number().int().positive().optional() }),
    );

    expect(result.type).toBe('object');
    expect(result.properties).toMatchObject({
      file_path: { type: 'string' },
      limit: { type: 'integer', exclusiveMinimum: 0 },
    });
    expect(result.required).toEqual(['file_path']);
  });
});

describe('toAnthropicMessages', () => {
  it('preserves text, tool, result, and opaque block order', () => {
    const messages: readonly Message[] = [
      { role: 'user', content: 'work' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'checking' },
          { type: 'opaque_llm', value: { type: 'thinking', thinking: 'hidden', signature: 'sig' } },
          { type: 'tool_use', id: 'tool-1', name: 'ReadFile', input: { file_path: 'a.txt' } },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'hello',
            is_error: false,
          },
        ],
      },
    ];

    expect(toAnthropicMessages(messages)).toEqual([
      { role: 'user', content: 'work' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'checking' },
          { type: 'thinking', thinking: 'hidden', signature: 'sig' },
          { type: 'tool_use', id: 'tool-1', name: 'ReadFile', input: { file_path: 'a.txt' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'hello', is_error: false },
        ],
      },
    ]);
  });

  it('rejects opaque blocks outside assistant history', () => {
    const injected: readonly Message[] = [
      { role: 'user', content: [{ type: 'opaque_llm', value: { type: 'thinking' } }] },
    ];

    expect(() => toAnthropicMessages(injected)).toThrow(/assistant/i);
  });
});
