import type { ContentBlock, JsonValue, Message } from '../core/types.js';
import { ProtocolError } from './errors.js';

export interface AnthropicMessageValue {
  readonly role: 'user' | 'assistant';
  readonly content: string | readonly Readonly<Record<string, unknown>>[];
}

function isJsonObject(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function opaqueToWire(value: JsonValue): Readonly<Record<string, unknown>> {
  if (!isJsonObject(value) || (value.type !== 'thinking' && value.type !== 'redacted_thinking')) {
    throw new ProtocolError('Only verified thinking blocks may be restored as opaque content');
  }
  return { ...value };
}

function blockToWire(
  block: ContentBlock,
  role: Message['role'],
): Readonly<Record<string, unknown>> {
  if (block.type === 'opaque_llm') {
    if (role !== 'assistant') {
      throw new ProtocolError('Opaque LLM blocks are only valid in assistant history');
    }
    return opaqueToWire(block.value);
  }
  if (block.type === 'text') {
    return { type: 'text', text: block.text };
  }
  if (block.type === 'tool_use') {
    return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
  }
  return {
    type: 'tool_result',
    tool_use_id: block.tool_use_id,
    content: block.content,
    ...(block.is_error === undefined ? {} : { is_error: block.is_error }),
  };
}

/** Converts internal history to the provider wire shape while preserving content order. */
export function toAnthropicMessages(
  messages: readonly Message[],
): readonly AnthropicMessageValue[] {
  return messages.map((message) => {
    if (message.role === 'system') {
      throw new ProtocolError('System messages must be supplied through systemPrompt');
    }
    return {
      role: message.role,
      content:
        typeof message.content === 'string'
          ? message.content
          : message.content.map((block) => blockToWire(block, message.role)),
    };
  });
}
