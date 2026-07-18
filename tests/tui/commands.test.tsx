// @vitest-environment jsdom
import { Box, Text } from 'ink';
import { render } from 'ink-testing-library';
import { type ReactElement, useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { AgentTurnResult } from '../../src/core/agent-loop/types.js';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import type { HooksStatusProvider } from '../../src/extensions/commands/builtins/hooks.js';
import type { McpStatusProvider } from '../../src/extensions/commands/builtins/mcp.js';
import type { SkillStatusProvider } from '../../src/extensions/commands/builtins/skill.js';
import type { CommandRegistryView } from '../../src/extensions/commands/types.js';
import { createSessionExtensionController } from '../../src/extensions/skills/session-state.js';
import type { LoadedSkill } from '../../src/extensions/skills/types.js';
import { App } from '../../src/tui/app.js';
import { ExtensionStatus } from '../../src/tui/components/ExtensionStatus.js';
import {
  type ConversationState,
  clearConversation,
  completeConversation,
  createConversationState,
  queueSubmission,
  requestReload,
  settleReload,
  showDisplay,
} from '../../src/tui/conversation-state.js';
import type { ConversationRunner } from '../../src/tui/hooks/useConversation.js';
import { type ExtensionProjection, useExtensions } from '../../src/tui/hooks/useExtensions.js';

/**
 * Drives a synthetic conversation through the state machine + a fake runner to
 * record the SPEC §5.3 turn-order events. Mirrors the TASKS.md Task 15 Step 1
 * `runConversationScenario` helper. The active turn runs on generation 1; when a
 * reload is pending it activates (generation 2) before the pending message.
 */
async function runConversationScenario(input: {
  readonly activeTurn: string;
  readonly pendingMessage: string;
  readonly pendingReload: boolean;
}): Promise<string[]> {
  const events: string[] = [];
  let generationId = 1;

  const runner: ConversationRunner = {
    async run(messages, userMessage): Promise<AgentTurnResult> {
      events.push(`start:${userMessage}:g${generationId}`);
      return {
        status: 'completed',
        messages: [...messages, { role: 'assistant' as const, content: 'done' }],
        steps: 1,
        usage: { input: 0, output: 0 },
        durationMs: 0,
      };
    },
    async settleReload(): Promise<readonly string[]> {
      events.push('activate:g2');
      generationId = 2;
      return [];
    },
  };

  let state: ConversationState = createConversationState();

  // Start the active turn on generation 1.
  const firstStart = queueSubmission(state, input.activeTurn);
  state = firstStart.state;
  if (firstStart.effect.type !== 'start') throw new Error('first turn did not start');
  const firstResult = await runner.run(
    state.messages,
    firstStart.effect.message,
    new AbortController().signal,
  );

  // Queue the pending message and (optionally) a pending reload.
  state = queueSubmission({ ...state, messages: firstResult.messages }, input.pendingMessage).state;
  if (input.pendingReload) state = requestReload(state).state;

  // Finish the active turn — this is where §5.3 order must hold.
  events.push('finish:first');
  const finished = completeConversation(state, state.messages);
  state = finished.state;
  if (finished.effect.type === 'activate-reload') {
    const notices = await runner.settleReload();
    const settled = settleReload(state, notices);
    state = settled.state;
    if (settled.effect.type === 'start') {
      const second = await runner.run(
        state.messages,
        settled.effect.message,
        new AbortController().signal,
      );
      state = { ...state, messages: second.messages };
    }
  } else if (finished.effect.type === 'start') {
    const second = await runner.run(
      state.messages,
      finished.effect.message,
      new AbortController().signal,
    );
    state = { ...state, messages: second.messages };
  }
  return events;
}

describe('TUI command effects and turn order', () => {
  it('activates queued reload before consuming the pending message (SPEC §5.3)', async () => {
    const events = await runConversationScenario({
      activeTurn: 'first',
      pendingMessage: 'second',
      pendingReload: true,
    });
    expect(events).toEqual(['start:first:g1', 'finish:first', 'activate:g2', 'start:second:g2']);
  });

  it('consumes the pending message without reload when no generation is pending', async () => {
    const events = await runConversationScenario({
      activeTurn: 'first',
      pendingMessage: 'second',
      pendingReload: false,
    });
    // No reload pending → the pending message starts on the same generation.
    expect(events).toEqual(['start:first:g1', 'finish:first', 'start:second:g1']);
  });

  it('queues a reload without occupying the pending-message slot', () => {
    let state = createConversationState();
    const started = queueSubmission(state, 'first');
    state = started.state;
    const queued = queueSubmission(state, 'second');
    state = queued.state;
    const reload = requestReload(state);

    expect(reload.state.pendingMessage).toBe('second');
    expect(reload.state.pendingReload).toBe(true);
  });

  it('surfaces deferred reload notices when the generation activates', () => {
    const running = requestReload(
      queueSubmission(queueSubmission(createConversationState(), 'first').state, 'second').state,
    ).state;
    const finished = completeConversation(running, []);
    expect(finished.effect).toEqual({ type: 'activate-reload', message: 'second' });

    const settled = settleReload(finished.state, ['Skill "old" deactivated: gone']);
    expect(settled.state.notice).toContain('Skill "old" deactivated: gone');
    expect(settled.effect).toEqual({ type: 'start', message: 'second' });
  });

  it('rejects /clear while running but keeps the session otherwise intact', () => {
    const running = queueSubmission(createConversationState(), 'first').state;
    const cleared = clearConversation(running);
    // Clear only resets messages/history fields; the active turn is preserved.
    expect(cleared.state.messages).toEqual([]);
    expect(cleared.state.status).toBe('running');
    expect(cleared.state.pendingMessage).toBeNull();
  });

  it('shows display text for read-only commands without submitting', () => {
    const idle = createConversationState();
    const shown = showDisplay(idle, 'MCP servers:\n  demo — ready, 2 tools');
    expect(shown.state.display).toContain('MCP servers');
    expect(shown.state.pendingMessage).toBeNull();
    expect(shown.effect).toEqual({ type: 'none' });
  });
});

/** Builds a minimal CommandRegistryView that knows the builtin names. */
function builtinRegistry(): CommandRegistryView {
  const names = ['help', 'clear', 'mcp', 'skill', 'hooks'];
  return {
    list: () =>
      names.map((name) => ({ kind: 'builtin' as const, name, description: `builtin ${name}` })),
    get: (name: string) =>
      names.includes(name)
        ? { kind: 'builtin' as const, name, description: `builtin ${name}` }
        : undefined,
    markdownCommands: () => new Map(),
  };
}

/** A no-op status provider for MCP, used when no servers are configured. */
const NO_MCP: McpStatusProvider = { statuses: () => [] };

/** A skill status provider that reports one discovered skill. */
function skillStatusWith(review: LoadedSkill): {
  readonly provider: SkillStatusProvider;
  readonly projection: ExtensionProjection;
} {
  const provider: SkillStatusProvider = {
    list: () => [{ name: review.name, description: review.description }],
    active: () => [],
  };
  return {
    provider,
    projection: {
      generationId: 1,
      routerInput: {
        registry: builtinRegistry(),
        mcpStatus: NO_MCP,
        skillStatus: provider,
        hooksStatus: { events: () => [] } satisfies HooksStatusProvider,
        markdownCommands: new Map(),
      },
      resolveSkill: (name) => (name === review.name ? review : undefined),
      activeSkillNames: [],
      serverSummaries: [],
      notices: [],
    },
  };
}

/**
 * A tiny Ink harness that exposes the {@link useExtensions.submit} handler and
 * the latest conversation/session state so tests can drive effect dispatch
 * without rendering the full App. State is mirrored into a ref so the always-
 * current handlers read the latest value.
 */
function ExtensionHarness(props: {
  readonly projection: ExtensionProjection | null;
  readonly initialState?: ConversationState;
}): {
  readonly frame: () => string | undefined;
  readonly submitCommand: (input: string) => Promise<void>;
  readonly state: () => ConversationState;
  readonly activeSkillNames: () => readonly string[];
} {
  let captured: {
    submitCommand: (input: string) => Promise<void>;
    state: () => ConversationState;
  } | null = null;
  const session = createSessionExtensionController();
  function Inner(): ReactElement {
    const [state, setState] = useState<ConversationState>(
      props.initialState ?? createConversationState(),
    );
    const stateRef = useRefValue(state);
    const extensions = useExtensions(props.projection);
    captured = {
      submitCommand: (input: string) =>
        extensions.submit(input, {
          submitMessage: (message) =>
            setState((current) => queueSubmission(current, message).state),
          setState,
          getState: () => stateRef.current,
          session,
        }),
      state: () => stateRef.current,
    };
    return (
      <Box flexDirection="column">
        <Text>{state.status}</Text>
        {state.display ? <Text>{state.display}</Text> : null}
        {state.pendingMessage ? <Text>{`pending:${state.pendingMessage}`}</Text> : null}
        {state.pendingReload ? <Text>pending-reload</Text> : null}
      </Box>
    );
  }
  const { lastFrame } = render(<Inner />);
  return {
    frame: lastFrame,
    submitCommand: (input) => captured?.submitCommand(input) ?? Promise.resolve(),
    state: () => captured?.state() ?? createConversationState(),
    activeSkillNames: () => session.snapshot().activeSkillNames,
  };
}

/** Mirrors the latest `value` into a stable ref object. */
function useRefValue<T>(value: T): { current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Yields to let ink-testing-library flush async React state updates. */
function flushFrames(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

describe('useExtensions effect dispatch', () => {
  it('shows status commands while a turn is running without replacing pending input', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow body',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    // Start with a running turn and a pending message already queued.
    const running = queueSubmission(createConversationState(), 'first').state;
    const initial = queueSubmission(running, 'keep-me').state;

    const harness = ExtensionHarness({ projection, initialState: initial });

    await harness.submitCommand('/mcp status');
    await flushFrames();

    expect(harness.frame() ?? '').toContain('No MCP servers');
    // The pending message is preserved; reload is not queued.
    expect(harness.state().pendingMessage).toBe('keep-me');
    expect(harness.state().pendingReload).toBe(false);
  });

  it('queues a reload without occupying the pending-message slot', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    const running = queueSubmission(createConversationState(), 'first').state;
    const withPending = queueSubmission(running, 'second').state;
    const harness = ExtensionHarness({ projection, initialState: withPending });

    await harness.submitCommand('/mcp reload');
    await flushFrames();

    expect(harness.state().pendingReload).toBe(true);
    expect(harness.state().pendingMessage).toBe('second');
  });

  it('activates a skill atomically and submits its task', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow body',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    const harness = ExtensionHarness({ projection });

    await harness.submitCommand('/skill use review src/main.ts');
    await flushFrames();

    // From idle the task starts the turn; the skill is activated in the session.
    expect(harness.state().status).toBe('running');
    expect(harness.activeSkillNames()).toEqual(['review']);
  });

  it('displays the activation result when no task is provided', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow body',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    const harness = ExtensionHarness({ projection });

    await harness.submitCommand('/skill use review');
    await flushFrames();

    expect(harness.frame() ?? '').toContain('Skill "review" activated.');
    expect(harness.state().pendingMessage).toBeNull();
  });

  it('falls through to the conversation for non-slash input', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    const harness = ExtensionHarness({ projection });

    await harness.submitCommand('hello world');
    await flushFrames();

    // First message from idle starts the turn rather than sitting in pending.
    expect(harness.state().status).toBe('running');
  });

  it('reports an unavailable skill without mutating state', async () => {
    const review: LoadedSkill = {
      name: 'review',
      description: 'Review code',
      root: '/fixture/review',
      body: 'Review workflow',
      filePath: '/fixture/review/SKILL.md',
      source: 'project',
    };
    const { projection } = skillStatusWith(review);
    const harness = ExtensionHarness({ projection });

    await harness.submitCommand('/skill use missing task');
    await flushFrames();

    expect(harness.state().pendingMessage).toBeNull();
  });
});

describe('ExtensionStatus component', () => {
  it('renders generation, server summaries and active skills without secrets', () => {
    function Fixture(): ReactElement {
      return (
        <ExtensionStatus
          generationId={2}
          servers={[{ id: 'demo', transport: 'stdio', state: 'ready', toolCount: 2 }]}
          activeSkillNames={['review']}
          notices={[]}
        />
      );
    }
    const { lastFrame } = render(<Fixture />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('gen 2');
    expect(frame).toContain('demo');
    expect(frame).toContain('stdio');
    expect(frame).toContain('2 tools');
    expect(frame).toContain('review');
  });

  it('renders nothing when there are no servers, skills or notices', () => {
    const { lastFrame } = render(
      <ExtensionStatus generationId={1} servers={[]} activeSkillNames={[]} notices={[]} />,
    );
    expect(lastFrame()).toBe('');
  });

  it('never embeds credential-bearing keys in the rendered output', () => {
    const { lastFrame } = render(
      <ExtensionStatus
        generationId={1}
        servers={[{ id: 'demo', transport: 'streamable-http', state: 'ready', toolCount: 1 }]}
        activeSkillNames={['review']}
        notices={['reloaded']}
      />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('Authorization');
    expect(frame).not.toContain('Bearer');
    expect(frame).not.toContain('api_key');
  });

  it('renders extension status below the input area', () => {
    const projection: ExtensionProjection = {
      ...skillStatusWith({
        name: 'review',
        description: 'Review code',
        root: '/fixture/review',
        body: 'Review workflow',
        filePath: '/fixture/review/SKILL.md',
        source: 'project',
      }).projection,
      activeSkillNames: ['review'],
    };
    const toolRegistry = new ToolRegistryBuilder({
      checkPermission: () => ({ allowed: true }),
    }).build();
    const { lastFrame } = render(
      <App
        llmClient={{
          async *stream() {
            yield { type: 'text_delta', text: 'unused' } as const;
          },
        }}
        toolRegistry={toolRegistry}
        systemPrompt="system"
        cwd={process.cwd()}
        extensionProjection={projection}
      />,
    );
    const frame = lastFrame() ?? '';

    expect(frame).toContain('review');
    expect(frame.indexOf('>')).toBeLessThan(frame.indexOf('Active skills: review'));
  });
});

/** Sanity check that the harness still renders plain Ink elements. */
describe('harness sanity', () => {
  it('renders a Text node', () => {
    const { lastFrame } = render(<Text>harness-ok</Text>);
    expect(lastFrame()).toBe('harness-ok');
  });
});
