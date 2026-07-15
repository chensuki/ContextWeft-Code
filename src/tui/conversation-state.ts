import type { Message } from '../core/types.js';

/**
 * Conversation state machine (SPEC §5.3, Task 15).
 *
 * Owns the message history, the single active/pending turn policy, the
 * pending-reload flag and transient notice/display text. The state is pure
 * data: every transition returns a brand-new {@link ConversationState} plus a
 * {@link ConversationEffect} that the hook layer interprets. Reload does NOT
 * occupy the pending-message slot (SPEC §5.3 "配置 reload 不占用 pending message
 * 槽").
 */
export interface ConversationState {
  readonly messages: readonly Message[];
  readonly status: 'idle' | 'running';
  readonly pendingMessage: string | null;
  /**
   * True when a generation reload was queued while a turn was running. The
   * pending generation activates after the active turn releases its lease;
   * only then is the pending message consumed (SPEC §5.3).
   */
  readonly pendingReload: boolean;
  /** Session-level info line (queued/error messages). */
  readonly notice: string | null;
  /** Transient command output (`/mcp status`, `/help`, …) shown above input. */
  readonly display: string | null;
}

export type ConversationEffect =
  | { readonly type: 'start'; readonly message: string }
  | { readonly type: 'activate-reload'; readonly message: string | null }
  | { readonly type: 'none' };

export interface ConversationTransition {
  readonly state: ConversationState;
  readonly effect: ConversationEffect;
}

/** Creates an empty, idle conversation state. */
export function createConversationState(): ConversationState {
  return {
    messages: [],
    status: 'idle',
    pendingMessage: null,
    pendingReload: false,
    notice: null,
    display: null,
  };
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
    // Append the user message immediately so the TUI renders it during the
    // turn rather than only after completion. The runner receives the prior
    // history (without this appended message) because runAgentTurn adds the
    // user message itself via initialHistory — see runConversationTurn.
    return {
      state: {
        ...state,
        messages: [...state.messages, { role: 'user', content: message }],
        status: 'running',
        notice: null,
        display: null,
      },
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

/**
 * Marks a queued reload (SPEC §8.3). Reload is always allowed: when idle the
 * runtime activates immediately and the hook clears the flag; when running the
 * generation stays pending until the active lease releases. Reload never
 * occupies the pending-message slot.
 */
export function requestReload(state: ConversationState): ConversationTransition {
  if (state.status === 'idle') {
    return { state: { ...state, pendingReload: false }, effect: { type: 'none' } };
  }
  return {
    state: { ...state, pendingReload: true, notice: 'Reload queued' },
    effect: { type: 'none' },
  };
}

/** Sets transient command display text (e.g. `/mcp status` output). */
export function showDisplay(state: ConversationState, text: string): ConversationTransition {
  return { state: { ...state, display: text }, effect: { type: 'none' } };
}

/** Resets the conversation history (idle only); active skills cleared by caller. */
export function clearConversation(state: ConversationState): ConversationTransition {
  return {
    state: {
      ...createConversationState(),
      pendingReload: state.pendingReload,
      status: state.status,
      pendingMessage: state.pendingMessage,
    },
    effect: { type: 'none' },
  };
}

/**
 * Finishes one turn following the SPEC §5.3 order:
 * finish → release lease → activate pending generation → consume pending message.
 *
 * When a reload is pending, the effect is `activate-reload` so the hook can run
 * deferred reload notices before the pending message starts on the new
 * generation. With no pending reload the behaviour is unchanged from M1: the
 * pending message (if any) starts immediately.
 */
export function completeConversation(
  state: ConversationState,
  messages: readonly Message[],
): ConversationTransition {
  if (state.pendingReload) {
    return {
      state: { ...state, messages, pendingReload: false },
      effect: { type: 'activate-reload', message: state.pendingMessage },
    };
  }
  return consumePending({ ...state, messages });
}

/**
 * Settles the conversation after a pending reload has activated (SPEC §5.3).
 * The deferred reload notices are surfaced as the notice line, then the pending
 * message (if any) starts on the now-active generation. The notice persists so
 * the user sees which skills were deactivated while the next turn runs.
 */
export function settleReload(
  state: ConversationState,
  notices?: readonly string[],
): ConversationTransition {
  const notice =
    notices !== undefined && notices.length > 0 ? notices.join('\n') : null;
  if (state.pendingMessage !== null) {
    return {
      state: {
        ...state,
        pendingReload: false,
        status: 'running',
        pendingMessage: null,
        notice,
        display: null,
      },
      effect: { type: 'start', message: state.pendingMessage },
    };
  }
  return {
    state: { ...state, pendingReload: false, status: 'idle', pendingMessage: null, notice, display: null },
    effect: { type: 'none' },
  };
}

/** Starts the pending message when present, otherwise returns to idle. */
function consumePending(state: ConversationState): ConversationTransition {
  if (state.pendingMessage !== null) {
    return {
      state: {
        ...state,
        status: 'running',
        pendingMessage: null,
        notice: null,
        display: null,
      },
      effect: { type: 'start', message: state.pendingMessage },
    };
  }
  return {
    state: { ...state, status: 'idle', pendingMessage: null, notice: null, display: null },
    effect: { type: 'none' },
  };
}
