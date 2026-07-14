import type { Message } from '../core/types.js';

export interface ConversationState {
  readonly messages: readonly Message[];
  readonly status: 'idle' | 'running';
  readonly pendingMessage: string | null;
  readonly notice: string | null;
}

export type ConversationEffect =
  | { readonly type: 'start'; readonly message: string }
  | { readonly type: 'none' };

export interface ConversationTransition {
  readonly state: ConversationState;
  readonly effect: ConversationEffect;
}

export function createConversationState(): ConversationState {
  return { messages: [], status: 'idle', pendingMessage: null, notice: null };
}

/** Creates the final, non-sensitive idle-exit summary. */
export function summarizeSession(messages: readonly Message[]): string {
  const turns = messages.filter(
    (message) => message.role === 'user' && message.visibility !== 'internal',
  ).length;
  return `Session ended · ${turns} user turns`;
}

/** Applies the one-active-turn and one-pending-message submission policy. */
export function queueSubmission(state: ConversationState, message: string): ConversationTransition {
  if (!message.trim()) return { state, effect: { type: 'none' } };
  if (state.status === 'idle') {
    return {
      state: { ...state, status: 'running', notice: null },
      effect: { type: 'start', message },
    };
  }
  if (state.pendingMessage === null) {
    return {
      state: { ...state, pendingMessage: message, notice: 'Message queued' },
      effect: { type: 'none' },
    };
  }
  return {
    state: { ...state, notice: 'Agent is busy; one pending message is already queued' },
    effect: { type: 'none' },
  };
}

/** Finishes one turn and starts the saved pending message when present. */
export function completeConversation(
  state: ConversationState,
  messages: readonly Message[],
): ConversationTransition {
  if (state.pendingMessage !== null) {
    return {
      state: { messages, status: 'running', pendingMessage: null, notice: null },
      effect: { type: 'start', message: state.pendingMessage },
    };
  }
  return {
    state: { messages, status: 'idle', pendingMessage: null, notice: null },
    effect: { type: 'none' },
  };
}
