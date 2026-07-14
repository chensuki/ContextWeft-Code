import { describe, expect, it } from 'vitest';
import type { Message } from '../../src/core/types.js';
import { appendMultiline } from '../../src/tui/components/InputBox.js';
import { MessageView } from '../../src/tui/components/Message.js';
import {
  completeConversation,
  createConversationState,
  queueSubmission,
  summarizeSession,
} from '../../src/tui/conversation-state.js';
import { reduceUiEvent } from '../../src/tui/hooks/useAgentTurn.js';

describe('conversation state', () => {
  it('allows one active turn and exactly one pending message', () => {
    const initial = createConversationState();
    const first = queueSubmission(initial, 'first');
    const second = queueSubmission(first.state, 'second');
    const third = queueSubmission(second.state, 'third');

    expect(first.effect).toEqual({ type: 'start', message: 'first' });
    expect(second.state.pendingMessage).toBe('second');
    expect(third.effect).toEqual({ type: 'none' });
    expect(third.state.pendingMessage).toBe('second');
    expect(third.state.notice).toMatch(/busy/i);
  });

  it('automatically starts and clears the pending message after a turn', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const queued = queueSubmission(running, 'second').state;
    const messages: readonly Message[] = [{ role: 'assistant', content: 'done' }];

    const completed = completeConversation(queued, messages);

    expect(completed.effect).toEqual({ type: 'start', message: 'second' });
    expect(completed.state).toMatchObject({ status: 'running', pendingMessage: null });
    expect(completed.state.messages).toEqual(messages);
  });
});

describe('TUI projections', () => {
  it('summarizes only visible user turns when exiting', () => {
    const messages: readonly Message[] = [
      { role: 'user', content: 'runtime', visibility: 'internal' },
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'two' },
    ];

    expect(summarizeSession(messages)).toBe('Session ended · 2 user turns');
  });

  it('does not embed internal or opaque values in rendered elements', () => {
    expect(
      MessageView({ message: { role: 'user', content: 'secret', visibility: 'internal' } }),
    ).toBeNull();
    const rendered = MessageView({
      message: {
        role: 'assistant',
        content: [
          { type: 'opaque_llm', value: { type: 'thinking', thinking: 'hidden-value' } },
          { type: 'text', text: 'visible-value' },
        ],
      },
    });

    expect(JSON.stringify(rendered)).toContain('visible-value');
    expect(JSON.stringify(rendered)).not.toContain('hidden-value');
  });

  it('appends Ctrl+O newlines and reduces UI-safe stream events', () => {
    expect(appendMultiline('one')).toBe('one\n');
    const text = reduceUiEvent({ text: '', toolCalls: [] }, { type: 'text_delta', text: 'hello' });
    const tool = reduceUiEvent(text, {
      type: 'tool_input_delta',
      index: 0,
      toolUseId: 'id',
      name: 'ReadFile',
      partialJson: '{}',
    });

    expect(tool).toEqual({ text: 'hello', toolCalls: [{ id: 'id', name: 'ReadFile' }] });
  });
});
