import type { LLMError } from '../../llm/errors.js';
import type { LlmClient, LlmUiEvent, TokenUsage } from '../../llm/types.js';
import type { ToolRegistryView } from '../tool-registry/index.js';
import type { ContentBlock, Message, OpaqueLlmBlock, Role, ToolResult } from '../types.js';

/** Display-safe lifecycle events emitted by an Agent Turn. */
export type AgentUiEvent =
  | LlmUiEvent
  | {
      readonly type: 'tool_call';
      readonly toolUseId: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: 'tool_result';
      readonly toolUseId: string;
      readonly result: Pick<ToolResult, 'content' | 'is_error' | 'is_recoverable'>;
    };

export interface AgentTurnConfig {
  readonly systemPrompt: string;
  readonly messages: readonly Message[];
  readonly userMessage: string;
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistryView;
  readonly cwd: string;
  readonly abortSignal: AbortSignal;
  readonly maxSteps?: number;
  readonly loopWindow?: number;
  readonly onEvent?: (event: AgentUiEvent) => void;
  readonly onStep?: (snapshot: AgentStepSnapshot) => void;
  /**
   * Internal extension context injected between the runtime context and the
   * current user message (SPEC §9.3). Every message must be
   * `visibility: 'internal'`; the TUI never renders them. Omitting the field
   * keeps the M1 history ordering intact.
   */
  readonly extensionContext?: readonly Message[];
}

export interface SnapshotOpaqueLlmBlock {
  readonly type: 'opaque_llm';
  readonly redacted: true;
  readonly originalType: 'thinking' | 'redacted_thinking';
}

export type SnapshotContentBlock = Exclude<ContentBlock, OpaqueLlmBlock> | SnapshotOpaqueLlmBlock;

export interface SnapshotMessage {
  readonly role: Role;
  readonly content: readonly SnapshotContentBlock[] | string;
  readonly visibility?: 'visible' | 'internal';
}

export interface AgentStepSnapshot {
  readonly step: number;
  readonly messages: readonly SnapshotMessage[];
  readonly recentToolSignatures: readonly string[];
}

export interface AgentTurnResult {
  readonly status: 'completed' | 'cancelled' | 'failed';
  readonly messages: readonly Message[];
  readonly steps: number;
  readonly usage: TokenUsage;
  readonly durationMs: number;
  readonly error?: LLMError;
}
