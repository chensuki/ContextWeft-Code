import type { Message, OpaqueLlmBlock } from '../core/types.js';
import type { LLMError } from './errors.js';

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export type LlmStreamEvent =
  | { readonly type: 'text_delta'; readonly text: string }
  | {
      readonly type: 'tool_input_delta';
      readonly index: number;
      readonly toolUseId: string;
      readonly name: string;
      readonly partialJson: string;
    }
  | { readonly type: 'content_block_stop'; readonly index: number }
  | { readonly type: 'opaque_block'; readonly index: number; readonly block: OpaqueLlmBlock }
  | { readonly type: 'usage'; readonly usage: TokenUsage }
  | { readonly type: 'message_stop'; readonly stopReason: string }
  | { readonly type: 'error'; readonly error: LLMError };

export type LlmUiEvent = Exclude<LlmStreamEvent, { readonly type: 'opaque_block' }>;

export interface LlmToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface LlmStreamRequest {
  readonly systemPrompt: string;
  readonly messages: readonly Message[];
  readonly tools: readonly LlmToolDefinition[];
  readonly maxOutputTokens: number;
  readonly abortSignal: AbortSignal;
}

export interface LlmClient {
  stream(request: LlmStreamRequest): AsyncIterable<LlmStreamEvent>;
}

export type LlmProvider = 'anthropic' | 'glm' | 'deepseek' | 'minimax';

export interface LlmConfig {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly maxOutputTokens: number;
}

export interface ProviderProfile {
  readonly id: LlmProvider;
  readonly defaultBaseUrl: string;
  readonly authMode: 'api-key' | 'auth-token';
}
