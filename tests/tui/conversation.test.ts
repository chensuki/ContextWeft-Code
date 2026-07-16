import { describe, expect, it } from 'vitest';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import type { Message } from '../../src/core/types.js';
import type { ExtensionRuntime, RuntimeGeneration, TurnLease } from '../../src/extensions/types.js';
import { appendMultiline } from '../../src/tui/components/InputBox.js';
import { MessageView } from '../../src/tui/components/Message.js';
import {
  clearConversation,
  completeConversation,
  createConversationState,
  queueSubmission,
  requestReload,
  settleReload,
  showDisplay,
  summarizeSession,
} from '../../src/tui/conversation-state.js';
import { reduceUiEvent } from '../../src/tui/hooks/useAgentTurn.js';
import { type AgentRunnerDependencies, createRunner } from '../../src/tui/runner.js';

/** A minimal RuntimeGeneration placeholder for stub runtimes. */
const STUB_GENERATION: RuntimeGeneration = {
  id: 1,
  commands: { list: () => [], get: () => undefined, markdownCommands: () => new Map() },
  skills: { list: () => [], get: () => undefined },
  tools: new ToolRegistryBuilder({ checkPermission: () => ({ allowed: true }) }).build(),
  hooks: { forEvent: () => [], isEmpty: () => true },
  mcpStatus: [],
  mcpClientIds: {},
};

describe('conversation state', () => {
  it('settles transient UI state after an Agent Turn completes', async () => {
    let starts = 0;
    let finishes = 0;
    const dependencies: AgentRunnerDependencies = {
      llmClient: {
        async *stream() {
          yield { type: 'text_delta', text: 'done' } as const;
          yield { type: 'content_block_stop', index: 0 } as const;
        },
      },
      toolRegistry: new ToolRegistryBuilder({
        checkPermission: () => ({ allowed: true }),
      }).build(),
      systemPrompt: 'system',
      cwd: process.cwd(),
    };
    const runner = createRunner(
      dependencies,
      () => undefined,
      () => (starts += 1),
      () => (finishes += 1),
    );

    const result = await runner.run([], 'hello', new AbortController().signal);

    expect(result.status).toBe('completed');
    expect(starts).toBe(1);
    expect(finishes).toBe(1);
  });

  it('does not duplicate the user message that the TUI already appended', async () => {
    const dependencies: AgentRunnerDependencies = {
      llmClient: {
        async *stream() {
          yield { type: 'text_delta', text: 'reply' } as const;
          yield { type: 'content_block_stop', index: 0 } as const;
        },
      },
      toolRegistry: new ToolRegistryBuilder({
        checkPermission: () => ({ allowed: true }),
      }).build(),
      systemPrompt: 'system',
      cwd: process.cwd(),
    };
    const runner = createRunner(
      dependencies,
      () => undefined,
      () => undefined,
      () => undefined,
    );

    // queueSubmission appends the user message for display; the runner must
    // strip it so runAgentTurn does not add the same message twice.
    const result = await runner.run(
      [{ role: 'user', content: 'hello' }] as readonly Message[],
      'hello',
      new AbortController().signal,
    );

    const userMessages = result.messages.filter((m) => m.role === 'user' && m.content === 'hello');
    expect(userMessages).toHaveLength(1);
  });

  it('preserves prior assistant messages in the pending-message path', async () => {
    const dependencies: AgentRunnerDependencies = {
      llmClient: {
        async *stream() {
          yield { type: 'text_delta', text: 'reply2' } as const;
          yield { type: 'content_block_stop', index: 0 } as const;
        },
      },
      toolRegistry: new ToolRegistryBuilder({
        checkPermission: () => ({ allowed: true }),
      }).build(),
      systemPrompt: 'system',
      cwd: process.cwd(),
    };
    const runner = createRunner(
      dependencies,
      () => undefined,
      () => undefined,
      () => undefined,
    );

    // When a pending message is consumed the trailing message is an assistant
    // response, not the user message — it must survive intact.
    const result = await runner.run(
      [{ role: 'assistant', content: 'reply1' }] as readonly Message[],
      'second message',
      new AbortController().signal,
    );

    expect(result.messages.some((m) => m.role === 'assistant' && m.content === 'reply1')).toBe(
      true,
    );
  });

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

  it('shows the user message immediately when a turn starts', () => {
    const initial = createConversationState();
    const transition = queueSubmission(initial, 'hello user');

    // The user message must appear in messages right away so the TUI renders
    // it during the turn, not only after the turn completes.
    expect(transition.state.messages).toHaveLength(1);
    expect(transition.state.messages[0]).toMatchObject({
      role: 'user',
      content: 'hello user',
    });
    expect(transition.state.status).toBe('running');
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

  it('queues a reload without occupying the pending-message slot', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const withPending = queueSubmission(running, 'second').state;
    const reloaded = requestReload(withPending);

    expect(reloaded.state.pendingMessage).toBe('second');
    expect(reloaded.state.pendingReload).toBe(true);
  });

  it('finishes with an activate-reload effect when a reload is pending', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const withPending = queueSubmission(running, 'second').state;
    const reloaded = requestReload(withPending).state;
    const messages: readonly Message[] = [{ role: 'assistant', content: 'done' }];

    const completed = completeConversation(reloaded, messages);

    expect(completed.effect).toEqual({ type: 'activate-reload', message: 'second' });
    expect(completed.state.pendingReload).toBe(false);
  });

  it('surfaces deferred notices and starts the pending message after settle', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const withPending = queueSubmission(running, 'second').state;
    const finished = completeConversation(requestReload(withPending).state, []).state;

    const settled = settleReload(finished, ['Skill "old" deactivated: gone']);
    expect(settled.state.notice).toContain('Skill "old" deactivated: gone');
    expect(settled.effect).toEqual({ type: 'start', message: 'second' });
  });

  it('clears history while preserving the active turn', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const cleared = clearConversation(running);

    expect(cleared.state.messages).toEqual([]);
    expect(cleared.state.status).toBe('running');
  });

  it('shows display text without submitting', () => {
    const shown = showDisplay(createConversationState(), 'MCP servers: none');
    expect(shown.state.display).toBe('MCP servers: none');
    expect(shown.state.pendingMessage).toBeNull();
  });
});

describe('runner Turn lease', () => {
  function stubDependencies(): AgentRunnerDependencies {
    return {
      llmClient: {
        async *stream() {
          yield { type: 'text_delta', text: 'ok' } as const;
          yield { type: 'content_block_stop', index: 0 } as const;
        },
      },
      toolRegistry: new ToolRegistryBuilder({
        checkPermission: () => ({ allowed: true }),
      }).build(),
      systemPrompt: 'system',
      cwd: process.cwd(),
    };
  }

  it('acquires and releases a Turn lease each run when a runtime is wired up', async () => {
    let leased = false;
    let released = false;
    let leasedGenerationId = 0;
    const leasedTools = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    }).build();
    const lease: TurnLease = {
      generationId: 7,
      commands: { list: () => [], get: () => undefined, markdownCommands: () => new Map() },
      tools: leasedTools,
      extensionContext: [],
      abortSignal: new AbortController().signal,
      async release(): Promise<void> {
        released = true;
      },
    };
    const runtime: ExtensionRuntime = {
      currentGeneration: STUB_GENERATION,
      status: Object.freeze({ revision: 0, notices: Object.freeze([]) }),
      subscribe(): () => void {
        return () => undefined;
      },
      beginTurn(): TurnLease {
        leased = true;
        leasedGenerationId = lease.generationId;
        return lease;
      },
      async reload() {
        return { generationId: 7, reloaded: true, pending: false, notices: [] };
      },
      async close(): Promise<void> {},
    };

    const runner = createRunner(
      stubDependencies(),
      () => undefined,
      () => undefined,
      () => undefined,
      { runtime },
    );

    const result = await runner.run([], 'hello', new AbortController().signal);
    expect(result.status).toBe('completed');
    expect(leased).toBe(true);
    expect(leasedGenerationId).toBe(7);
    expect(released).toBe(true);
  });

  it('delegates settleReload to the runtime and surfaces notices', async () => {
    const runtime: ExtensionRuntime = {
      currentGeneration: STUB_GENERATION,
      status: Object.freeze({ revision: 0, notices: Object.freeze([]) }),
      subscribe(): () => void {
        return () => undefined;
      },
      beginTurn(): TurnLease {
        throw new Error('not used');
      },
      async reload() {
        return { generationId: 2, reloaded: true, pending: false, notices: ['reloaded-ok'] };
      },
      async close(): Promise<void> {},
    };
    const runner = createRunner(
      stubDependencies(),
      () => undefined,
      () => undefined,
      () => undefined,
      { runtime },
    );

    const notices = await runner.settleReload();
    expect(notices).toEqual(['reloaded-ok']);
  });

  it('returns no notices from settleReload when no runtime is wired up', async () => {
    const runner = createRunner(
      stubDependencies(),
      () => undefined,
      () => undefined,
      () => undefined,
    );
    expect(await runner.settleReload()).toEqual([]);
  });
});

describe('TUI projections', () => {
  it('renders protocol user-role tool results as Tool instead of You', () => {
    const rendered = MessageView({
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'read-1',
            content: 'file contents',
            is_error: false,
          },
        ],
      },
    });
    const output = JSON.stringify(rendered);

    expect(output).toContain('Tool');
    expect(output).not.toContain('You');
  });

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
    const text = reduceUiEvent({ items: [] }, { type: 'text_delta', text: 'hello' });
    const tool = reduceUiEvent(text, {
      type: 'tool_input_delta',
      index: 0,
      toolUseId: 'id',
      name: 'ReadFile',
      partialJson: '{}',
    });

    expect(tool).toEqual({
      items: [
        { type: 'text', text: 'hello' },
        { type: 'tool', id: 'id', name: 'ReadFile' },
      ],
    });
  });
});
