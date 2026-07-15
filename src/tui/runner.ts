import { runAgentTurn } from '../core/agent-loop/loop.js';
import type { ToolRegistryView } from '../core/tool-registry/index.js';
import type { ExtensionRuntime, TurnLease } from '../extensions/types.js';
import type { LlmClient, LlmUiEvent } from '../llm/types.js';
import type { Message } from '../core/types.js';
import type { ConversationRunner } from './hooks/useConversation.js';

export interface AgentRunnerDependencies {
  readonly llmClient: LlmClient;
  readonly toolRegistry: ToolRegistryView;
  readonly systemPrompt: string;
  readonly cwd: string;
}

/**
 * Optional projection of the {@link ExtensionRuntime} the runner drives each
 * turn through (Task 15). When omitted the runner falls back to the inline
 * {@link AgentRunnerDependencies.toolRegistry}, preserving the M1 path.
 */
export interface ExtensionRuntimeHandle {
  readonly runtime: ExtensionRuntime;
}

/** Creates an Agent Turn runner that acquires/releases a Turn lease each run. */
export function createRunner(
  dependencies: AgentRunnerDependencies,
  onEvent: (event: LlmUiEvent) => void,
  onStart: () => void,
  onFinish: () => void,
  extensions?: ExtensionRuntimeHandle,
): ConversationRunner {
  return {
    run: async (messages, userMessage, abortSignal) => {
      onStart();
      const lease = await acquireLease(extensions);
      try {
        return await runAgentTurn({
          ...dependencies,
          ...(lease !== null ? resolveLeaseOverrides(lease) : {}),
          messages,
          userMessage,
          abortSignal: combineAbortSignals(abortSignal, lease?.abortSignal),
          onEvent,
        });
      } finally {
        await releaseLease(lease);
        onFinish();
      }
    },
    async settleReload(): Promise<readonly string[]> {
      const runtime = extensions?.runtime;
      if (runtime === undefined) return [];
      const result = await runtime.reload('manual');
      return result.notices;
    },
  };
}

/** Cancels a Turn when either the user or its pinned generation aborts. */
function combineAbortSignals(userSignal: AbortSignal, generationSignal?: AbortSignal): AbortSignal {
  if (generationSignal === undefined) return userSignal;
  return AbortSignal.any([userSignal, generationSignal]);
}

/** Acquires a Turn lease from the runtime, if one is wired up. */
async function acquireLease(
  extensions: ExtensionRuntimeHandle | undefined,
): Promise<TurnLease | null> {
  const runtime = extensions?.runtime;
  if (runtime === undefined) return null;
  return runtime.beginTurn();
}

/** Releases a previously acquired lease, ignoring failures. */
async function releaseLease(lease: TurnLease | null): Promise<void> {
  if (lease === null) return;
  await lease.release();
}

/** Builds the Agent Turn overrides pinned to the leased generation. */
function resolveLeaseOverrides(lease: TurnLease): {
  toolRegistry: ToolRegistryView;
  extensionContext: readonly Message[];
} {
  return {
    toolRegistry: lease.tools,
    extensionContext: lease.extensionContext,
  };
}
