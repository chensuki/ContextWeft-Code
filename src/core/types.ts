export type Role = 'user' | 'assistant' | 'system';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface OpaqueLlmBlock {
  readonly type: 'opaque_llm';
  readonly value: JsonValue;
}

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: 'tool_result';
      readonly tool_use_id: string;
      readonly content: string;
      readonly is_error?: boolean;
      readonly is_recoverable?: boolean;
    }
  | OpaqueLlmBlock;

export interface Message {
  readonly role: Role;
  readonly content: readonly ContentBlock[] | string;
  readonly visibility?: 'visible' | 'internal';
}

export interface ToolResult {
  readonly content: string;
  readonly is_error: boolean;
  readonly is_recoverable: boolean;
  readonly metadata?: Readonly<Record<string, JsonValue>>;
}
