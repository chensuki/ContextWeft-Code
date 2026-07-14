import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentTurnResult } from '../../core/agent-loop/types.js';
import type { Message } from '../../core/types.js';
import {
  type ConversationState,
  completeConversation,
  createConversationState,
  queueSubmission,
} from '../conversation-state.js';

export interface ConversationRunner {
  run(
    messages: readonly Message[],
    userMessage: string,
    abortSignal: AbortSignal,
  ): Promise<AgentTurnResult>;
}

/** Owns conversation history, cancellation, and the single pending-message slot. */
export function useConversation(runner: ConversationRunner): {
  readonly state: ConversationState;
  readonly submit: (message: string) => void;
  readonly cancel: () => void;
} {
  const [state, setState] = useState(createConversationState);
  const stateRef = useRef(state);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const update = useCallback((next: ConversationState) => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);
  const startRef = useRef<(message: string) => Promise<void>>(async () => undefined);
  startRef.current = async (message: string) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await runner.run(stateRef.current.messages, message, controller.signal);
      if (!mountedRef.current) return;
      const transition = completeConversation(stateRef.current, result.messages);
      const next =
        result.status === 'failed'
          ? { ...transition.state, notice: result.error?.message ?? 'Turn failed' }
          : transition.state;
      update(next);
      if (transition.effect.type === 'start') await startRef.current(transition.effect.message);
    } catch (error) {
      const transition = completeConversation(stateRef.current, stateRef.current.messages);
      update({
        ...transition.state,
        notice: error instanceof Error ? error.message : String(error),
      });
      if (transition.effect.type === 'start') await startRef.current(transition.effect.message);
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };
  const submit = useCallback(
    (message: string) => {
      const transition = queueSubmission(stateRef.current, message);
      update(transition.state);
      if (transition.effect.type === 'start') void startRef.current(transition.effect.message);
    },
    [update],
  );
  const cancel = useCallback(
    () => controllerRef.current?.abort(new Error('Cancelled by user')),
    [],
  );
  useEffect(
    () => () => {
      mountedRef.current = false;
      controllerRef.current?.abort(new Error('TUI unmounted'));
    },
    [],
  );
  return { state, submit, cancel };
}
