import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentTurnResult } from '../../core/agent-loop/types.js';
import type { Message } from '../../core/types.js';
import {
  type ConversationState,
  completeConversation,
  createConversationState,
  queueSubmission,
  settleReload,
} from '../conversation-state.js';

interface ConversationRefs {
  readonly state: { current: ConversationState };
  readonly controller: { current: AbortController | null };
  readonly mounted: { current: boolean };
  readonly start: { current: (message: string) => Promise<void> };
  readonly settleReload: { current: () => Promise<readonly string[]> };
}

export interface ConversationRunner {
  run(
    messages: readonly Message[],
    userMessage: string,
    abortSignal: AbortSignal,
  ): Promise<AgentTurnResult>;
  /**
   * Activates a pending generation after the active lease released and returns
   * the deferred reload notices (SPEC §5.3). Called only when a reload is
   * pending. Returns an empty list when there is nothing to report.
   */
  settleReload(): Promise<readonly string[]>;
}

/**
 * Drives one turn and, on completion, sequences the SPEC §5.3 post-turn order:
 * finish → activate pending reload (settle notices) → consume pending message.
 */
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
    if (transition.effect.type === 'activate-reload') {
      update({ ...next, status: 'running' });
      await applyPendingReload(refs, update);
      return;
    }
    update(next);
    if (transition.effect.type === 'start') await refs.start.current(transition.effect.message);
  } catch (error) {
    const transition = completeConversation(refs.state.current, refs.state.current.messages);
    update({
      ...transition.state,
      notice: error instanceof Error ? error.message : String(error),
    });
    if (transition.effect.type === 'start') await refs.start.current(transition.effect.message);
  } finally {
    if (refs.controller.current === controller) refs.controller.current = null;
  }
}

/** Activates the pending generation, then consumes the pending message. */
async function applyPendingReload(
  refs: ConversationRefs,
  update: (next: ConversationState) => void,
): Promise<void> {
  let notices: readonly string[] = [];
  try {
    notices = await refs.settleReload.current();
  } catch (error) {
    notices = [error instanceof Error ? error.message : 'Reload failed'];
  }
  if (!refs.mounted.current) return;
  const transition = settleReload(refs.state.current, notices);
  update(transition.state);
  if (transition.effect.type === 'start') await refs.start.current(transition.effect.message);
}

/** Owns conversation history, cancellation, and the single pending-message slot. */
export function useConversation(runner: ConversationRunner): {
  readonly state: ConversationState;
  readonly submit: (message: string) => void;
  readonly update: (next: ConversationState) => void;
  readonly cancel: () => void;
} {
  const [state, setState] = useState(createConversationState);
  const stateRef = useRef(state);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const startRef = useRef<(message: string) => Promise<void>>(async () => undefined);
  const settleRef = useRef<() => Promise<readonly string[]>>(async () => []);
  const refs = {
    state: stateRef,
    controller: controllerRef,
    mounted: mountedRef,
    start: startRef,
    settleReload: settleRef,
  };
  const updateState = useCallback((next: ConversationState) => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);
  startRef.current = (message) => runConversationTurn(runner, refs, updateState, message);
  settleRef.current = () => runner.settleReload();
  const submit = useCallback(
    (message: string) => {
      const transition = queueSubmission(stateRef.current, message);
      updateState(transition.state);
      if (transition.effect.type === 'start') void startRef.current(transition.effect.message);
    },
    [updateState],
  );
  const update = useCallback(
    (next: ConversationState) => {
      updateState(next);
    },
    [updateState],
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
  return { state, submit, update, cancel };
}
