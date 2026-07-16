import { describe, expect, it } from 'vitest';
import type { ToolRegistryView } from '../../src/core/tool-registry/index.js';
import type { ToolResult } from '../../src/core/types.js';
import type { LlmToolDefinition } from '../../src/llm/types.js';
import type {
  CommandArgumentValues,
  CommandRegistryView,
  LoadedMarkdownCommand,
} from '../../src/extensions/commands/types.js';
import type { HookRegistryView } from '../../src/extensions/hooks/types.js';
import { createSessionExtensionController } from '../../src/extensions/skills/session-state.js';
import type { SkillRegistryView } from '../../src/extensions/skills/types.js';
import type { ExtensionRuntime, RuntimeGeneration, TurnLease } from '../../src/extensions/types.js';
import { createExtensionProjection } from '../../src/tui/extension-projection.js';

const MARKDOWN_COMMAND: LoadedMarkdownCommand = Object.freeze({
  filePath: '/fixture/review.md',
  frontmatter: Object.freeze({ name: 'review', description: 'Review changes' }),
  body: 'Review {{args}}',
  expand: (values: CommandArgumentValues) => `Review ${values.args}`,
});

function generation(): RuntimeGeneration {
  const commands: CommandRegistryView = {
    list: () =>
      Object.freeze([{ kind: 'markdown', name: 'review', description: 'Review changes' }]),
    get: (name) =>
      name === 'review' ? { kind: 'markdown', name, description: 'Review changes' } : undefined,
    markdownCommands: () => new Map([['review', MARKDOWN_COMMAND]]),
  };
  const skills: SkillRegistryView = {
    list: () => Object.freeze([{ name: 'secure-review', description: 'Review security' }]),
    get: (name) =>
      name === 'secure-review'
        ? Object.freeze({
            name,
            description: 'Review security',
            root: '/fixture/secure-review',
            body: 'Security workflow',
            filePath: '/fixture/secure-review/SKILL.md',
            source: 'project' as const,
          })
        : undefined,
  };
  const hooks: HookRegistryView = {
    forEvent: (event) =>
      event === 'PreToolUse'
        ? Object.freeze([{ id: 'audit', event, command: 'secret-command', order: 1 }])
        : Object.freeze([]),
    isEmpty: () => false,
  };
  const tools: ToolRegistryView = Object.freeze({
    getSchemas: (): readonly LlmToolDefinition[] => Object.freeze([]),
    execute: async (): Promise<ToolResult> => ({
      content: '',
      is_error: false,
      is_recoverable: false,
    }),
  });
  return Object.freeze({
    id: 3,
    commands,
    skills,
    hooks,
    tools,
    mcpStatus: Object.freeze([
      {
        id: 'docs',
        transport: 'stdio' as const,
        state: 'ready' as const,
        toolCount: 2,
        toolNames: Object.freeze([]),
      },
    ]),
    mcpClientIds: Object.freeze({}),
  });
}

function runtime(currentGeneration: RuntimeGeneration): ExtensionRuntime {
  return {
    currentGeneration,
    status: Object.freeze({ revision: 4, notices: Object.freeze(['reload activated']) }),
    subscribe: () => () => undefined,
    beginTurn: (): TurnLease => {
      throw new Error('not used');
    },
    reload: async () => ({ generationId: 3, reloaded: false, pending: false, notices: [] }),
    close: async () => undefined,
  };
}

describe('createExtensionProjection', () => {
  it('projects the active generation and session without leaking hook commands or skill bodies', () => {
    const session = createSessionExtensionController();
    session.activate({ name: 'secure-review', body: 'Security workflow' });

    const projection = createExtensionProjection(runtime(generation()), session);

    expect(projection.generationId).toBe(3);
    expect(projection.routerInput.markdownCommands.get('review')?.body).toBe('Review {{args}}');
    expect(projection.routerInput.skillStatus.active()).toEqual(['secure-review']);
    expect(projection.routerInput.hooksStatus.events()).toEqual([
      { event: 'PreToolUse', id: 'audit', order: 1 },
    ]);
    expect(projection.serverSummaries).toEqual([
      { id: 'docs', transport: 'stdio', state: 'ready', toolCount: 2 },
    ]);
    expect(projection.notices).toEqual(['reload activated']);
    expect(JSON.stringify(projection)).not.toContain('secret-command');
    expect(JSON.stringify(projection.serverSummaries)).not.toContain('Security workflow');
  });
});
