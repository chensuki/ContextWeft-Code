import { runAgentTurn } from '../core/agent-loop/loop.js';
import type { ToolRegistryView } from '../core/tool-registry/index.js';
import type { LlmClient, LlmUiEvent } from '../llm/types.js';
import type { ConversationRunner } from './hooks/useConversation.js';

export interface AgentRunnerDependencies {
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistryView;
  readonly systemPrompt: string;
  readonly cwd: string;
}

/** Creates an Agent Turn runner with explicit transient-UI lifecycle callbacks. */
export function createRunner(
  dependencies: AgentRunnerDependencies,
  onEvent: (event: LlmUiEvent) => void,
  onStart: () => void,
  onFinish: () => void,
): ConversationRunner {
  return {
    run: async (messages, userMessage, abortSignal) => {
      onStart();
      try {
        return await runAgentTurn({
          ...dependencies,
          messages,
          userMessage,
          abortSignal,
          onEvent,
        });
      } finally {
        onFinish();
      }
    },
  };
}
