import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentTurnResult } from '../../core/agent-loop/types.js';
import type { Message } from '../../core/types.js';
import {
  type ConversationState,
  completeConversation,
  createConversationState,
  queueSubmission,
} from '../conversation-state.js';

interface ConversationRefs {
  readonly state: { current: ConversationState };
  readonly controller: { current: AbortController | null };
  readonly mounted: { current: boolean };
  readonly start: { current: (message: string) => Promise<void> };
}

export interface ConversationRunner {
  run(
    messages: readonly Message[],
    userMessage: string,
    abortSignal: AbortSignal,
  ): Promise<AgentTurnResult>;
}

async function runConversationTurn(
  runner: ConversationRunner,
  refs: ConversationRefs,
  update: (next: ConversationState) => void,
  message: string,
): Promise<void> {
  const controller = new AbortController();
  refs.controller.current = controller;
  try {
    const result = await runner.run(refs.state.current.messages, message, controller.signal);
    if (!refs.mounted.current) return;
    const transition = completeConversation(refs.state.current, result.messages);
    const next =
      result.status === 'failed'
        ? { ...transition.state, notice: result.error?.message ?? 'Turn failed' }
        : transition.state;
    update(next);
    if (transition.effect.type === 'start') await refs.start.current(transition.effect.message);
  } catch (error) {
    const transition = completeConversation(refs.state.current, refs.state.current.messages);
    update({ ...transition.state, notice: error instanceof Error ? error.message : String(error) });
    if (transition.effect.type === 'start') await refs.start.current(transition.effect.message);
  } finally {
    if (refs.controller.current === controller) refs.controller.current = null;
  }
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
  const startRef = useRef<(message: string) => Promise<void>>(async () => undefined);
  const refs = { state: stateRef, controller: controllerRef, mounted: mountedRef, start: startRef };
  const update = useCallback((next: ConversationState) => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);
  startRef.current = (message) => runConversationTurn(runner, refs, update, message);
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
