import { useCallback, useRef, useState } from 'react';
import type { LlmUiEvent } from '../../llm/types.js';

export interface AgentUiState {
  readonly text: string;
  readonly toolCalls: readonly { readonly id: string; readonly name: string }[];
}

const EMPTY_UI_STATE: AgentUiState = { text: '', toolCalls: [] };

/** Purely reduces one UI-safe stream event. */
export function reduceUiEvent(state: AgentUiState, event: LlmUiEvent): AgentUiState {
  if (event.type === 'text_delta') return { ...state, text: state.text + event.text };
  if (event.type !== 'tool_input_delta') return state;
  if (state.toolCalls.some((call) => call.id === event.toolUseId)) return state;
  return {
    ...state,
    toolCalls: [...state.toolCalls, { id: event.toolUseId, name: event.name }],
  };
}

/** Bridges async LLM events to batched React state updates. */
export function useAgentTurn(): {
  readonly state: AgentUiState;
  readonly onEvent: (event: LlmUiEvent) => void;
  readonly reset: () => void;
} {
  const [state, setState] = useState<AgentUiState>(EMPTY_UI_STATE);
  const textBuffer = useRef('');
  const scheduled = useRef(false);
  const flush = useCallback(() => {
    scheduled.current = false;
    const text = textBuffer.current;
    textBuffer.current = '';
    if (text) setState((current) => ({ ...current, text: current.text + text }));
  }, []);
  const onEvent = useCallback(
    (event: LlmUiEvent) => {
      if (event.type === 'text_delta') {
        textBuffer.current += event.text;
        if (!scheduled.current) {
          scheduled.current = true;
          queueMicrotask(flush);
        }
        return;
      }
      flush();
      setState((current) => reduceUiEvent(current, event));
    },
    [flush],
  );
  const reset = useCallback(() => {
    textBuffer.current = '';
    setState(EMPTY_UI_STATE);
  }, []);
  return { state, onEvent, reset };
}
