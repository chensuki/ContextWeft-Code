// @vitest-environment jsdom
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { useEffect } from 'react';
import { describe, expect, it } from 'vitest';
import type { AgentUiEvent } from '../../src/core/agent-loop/types.js';
import { reduceUiEvent, useAgentTurn } from '../../src/tui/hooks/useAgentTurn.js';
import type { AgentUiState } from '../../src/tui/hooks/useAgentTurn.js';

const EMPTY: AgentUiState = { items: [] };

describe('reduceUiEvent (pure reducer)', () => {
  it('accumulates text deltas in order', () => {
    let state = EMPTY;
    for (const text of ['Hel', 'lo', ' world']) {
      const event: AgentUiEvent = { type: 'text_delta', text };
      state = reduceUiEvent(state, event);
    }
    expect(state.items).toEqual([{ type: 'text', text: 'Hello world' }]);
  });

  it('records each distinct tool call once by id', () => {
    let state = EMPTY;
    const delta: AgentUiEvent = {
      type: 'tool_input_delta',
      index: 1,
      toolUseId: 'tool-1',
      name: 'ReadFile',
      partialJson: '{"file_path":"a"}',
    };
    state = reduceUiEvent(state, delta);
    state = reduceUiEvent(state, delta); // duplicate id → ignored
    state = reduceUiEvent(state, { ...delta, toolUseId: 'tool-2', name: 'Glob' });
    expect(state.items).toEqual([
      { type: 'tool', id: 'tool-1', name: 'ReadFile' },
      { type: 'tool', id: 'tool-2', name: 'Glob' },
    ]);
  });

  it('projects complete tool input and its result onto the existing tool row', () => {
    const started = reduceUiEvent(EMPTY, {
      type: 'tool_input_delta',
      index: 0,
      toolUseId: 'tool-1',
      name: 'ReadFile',
      partialJson: '{"file_',
    });
    const called = reduceUiEvent(started, {
      type: 'tool_call',
      toolUseId: 'tool-1',
      name: 'ReadFile',
      input: { file_path: 'a.txt' },
    });
    const finished = reduceUiEvent(called, {
      type: 'tool_result',
      toolUseId: 'tool-1',
      result: { content: 'contents', is_error: false, is_recoverable: false },
    });

    expect(finished.items).toEqual([
      {
        type: 'tool',
        id: 'tool-1',
        name: 'ReadFile',
        input: { file_path: 'a.txt' },
        result: { content: 'contents', is_error: false, is_recoverable: false },
      },
    ]);
  });

  it('ignores non-text, non-tool events without changing state', () => {
    const before: AgentUiState = { items: [{ type: 'text', text: 'kept' }] };
    const after = reduceUiEvent(before, { type: 'message_stop', stopReason: 'end_turn' });
    expect(after).toBe(before);
  });
});

/**
 * The hook bridges async stream events to batched React state. ink-testing-library
 * exposes state only through rendered output, so a host component forwards events
 * and prints text/tool names. This verifies the live hook, not just the reducer.
 */
function StreamHost(props: { readonly events: readonly AgentUiEvent[] }) {
  const agent = useAgentTurn();
  // Host intentionally fires the scripted events exactly once on mount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: test harness fires once
  useEffect(() => {
    const id = setTimeout(() => {
      for (const event of props.events) agent.onEvent(event);
    }, 0);
    return () => clearTimeout(id);
  }, []);
  return (
    <Text>
      {agent.state.items.map((item) => (item.type === 'text' ? item.text : item.name)).join('|')}
    </Text>
  );
}

describe('useAgentTurn (live hook via host render)', () => {
  it('batches multiple text deltas into one accumulated text', async () => {
    const events: AgentUiEvent[] = [
      { type: 'text_delta', text: 'Hel' },
      { type: 'text_delta', text: 'lo' },
      { type: 'text_delta', text: '!' },
    ];
    const { lastFrame } = render(<StreamHost events={events} />);
    // Allow the setTimeout(0) dispatch + the queueMicrotask flush to settle.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lastFrame()).toBe('Hello!');
  });

  it('reflects deduplicated tool calls in rendered output', async () => {
    const events: AgentUiEvent[] = [
      { type: 'tool_input_delta', index: 0, toolUseId: 'a', name: 'ReadFile', partialJson: '{}' },
      { type: 'tool_input_delta', index: 0, toolUseId: 'a', name: 'ReadFile', partialJson: '{}' },
      { type: 'tool_input_delta', index: 1, toolUseId: 'b', name: 'Glob', partialJson: '{}' },
    ];
    const { lastFrame } = render(<StreamHost events={events} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lastFrame()).toBe('ReadFile|Glob');
  });

  it('preserves text/tool/text stream order', async () => {
    const events: AgentUiEvent[] = [
      { type: 'text_delta', text: 'before' },
      { type: 'tool_input_delta', index: 0, toolUseId: 'a', name: 'ReadFile', partialJson: '{}' },
      { type: 'text_delta', text: 'after' },
    ];
    const { lastFrame } = render(<StreamHost events={events} />);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()).toBe('before|ReadFile|after');
  });
});
