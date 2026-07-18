import { useCallback, useRef, useState } from 'react';
import type { AgentUiEvent } from '../../core/agent-loop/types.js';
import type { ToolResult } from '../../core/types.js';

export type AgentUiItem =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool';
      readonly id: string;
      readonly name: string;
      readonly input?: unknown;
      readonly result?: Pick<ToolResult, 'content' | 'is_error' | 'is_recoverable'>;
    };

export interface AgentUiState {
  readonly items: readonly AgentUiItem[];
}

const EMPTY_UI_STATE: AgentUiState = { items: [] };

function appendText(items: readonly AgentUiItem[], text: string): readonly AgentUiItem[] {
  const last = items.at(-1);
  if (last?.type !== 'text') return [...items, { type: 'text', text }];
  return [...items.slice(0, -1), { type: 'text', text: last.text + text }];
}

function updateTool(
  state: AgentUiState,
  id: string,
  update: (item: Extract<AgentUiItem, { readonly type: 'tool' }>) => AgentUiItem,
): AgentUiState {
  return {
    items: state.items.map((item) =>
      item.type === 'tool' && item.id === id ? update(item) : item,
    ),
  };
}

/** Purely reduces one UI-safe Agent lifecycle event. */
export function reduceUiEvent(state: AgentUiState, event: AgentUiEvent): AgentUiState {
  if (event.type === 'text_delta') return { items: appendText(state.items, event.text) };
  if (event.type === 'tool_call') {
    const exists = state.items.some((item) => item.type === 'tool' && item.id === event.toolUseId);
    if (!exists) {
      return {
        items: [
          ...state.items,
          { type: 'tool', id: event.toolUseId, name: event.name, input: event.input },
        ],
      };
    }
    return updateTool(state, event.toolUseId, (item) => ({ ...item, input: event.input }));
  }
  if (event.type === 'tool_result') {
    return updateTool(state, event.toolUseId, (item) => ({ ...item, result: event.result }));
  }
  if (event.type !== 'tool_input_delta') return state;
  if (state.items.some((item) => item.type === 'tool' && item.id === event.toolUseId)) return state;
  return { items: [...state.items, { type: 'tool', id: event.toolUseId, name: event.name }] };
}

/** Bridges async LLM events to batched React state updates. */
export function useAgentTurn(): {
  readonly state: AgentUiState;
  readonly onEvent: (event: AgentUiEvent) => void;
  readonly reset: () => void;
} {
  const [state, setState] = useState<AgentUiState>(EMPTY_UI_STATE);
  const textBuffer = useRef('');
  const scheduled = useRef(false);
  const flush = useCallback(() => {
    scheduled.current = false;
    const text = textBuffer.current;
    textBuffer.current = '';
    if (text) {
      setState((current) => reduceUiEvent(current, { type: 'text_delta', text }));
    }
  }, []);
  const onEvent = useCallback(
    (event: AgentUiEvent) => {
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
