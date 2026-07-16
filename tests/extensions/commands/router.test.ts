import { describe, expect, it } from 'vitest';
import { CommandParseError } from '../../../src/extensions/commands/parser.js';
import {
  createCommandRouter,
  IDLE_RUNTIME_STATE,
  type CommandRouterInput,
  type CommandRuntimeState,
} from '../../../src/extensions/commands/router.js';
import type { CommandEffect } from '../../../src/extensions/commands/types.js';
import {
  describeMcpStatus,
  type McpStatusProvider,
  type McpServerSummary,
} from '../../../src/extensions/commands/builtins/mcp.js';
import type { SkillStatusProvider } from '../../../src/extensions/commands/builtins/skill.js';
import {
  describeHooksStatus,
  type HookSummary,
  type HooksStatusProvider,
} from '../../../src/extensions/commands/builtins/hooks.js';
import { describeHelp, type HelpSummary } from '../../../src/extensions/commands/builtins/help.js';
import type { LoadedMarkdownCommand } from '../../../src/extensions/commands/markdown-loader.js';
import type { CommandRegistryView } from '../../../src/extensions/commands/types.js';

/** Builds a minimal registry that only knows about builtin command names. */
function builtinOnlyRegistry(names: readonly string[] = []): CommandRegistryView {
  const all = ['help', 'clear', 'mcp', 'skill', 'hooks'];
  const set = new Set(names.length === 0 ? all : names);
  return {
    list: () =>
      [...set].map((name) => ({
        kind: 'builtin' as const,
        name,
        description: `builtin ${name}`,
      })),
    get: (name: string) =>
      set.has(name)
        ? { kind: 'builtin' as const, name, description: `builtin ${name}` }
        : undefined,
    markdownCommands: () => new Map(),
  };
}

/** A Markdown Command stub used to exercise the submit path without touching disk. */
function markdownCommand(name: string, body: string): LoadedMarkdownCommand {
  return {
    filePath: `/fixture/${name}.md`,
    frontmatter: { name, description: `Markdown ${name}` },
    body,
    expand: (values) =>
      body
        .replace(/\{\{args\}\}/gu, values.args)
        .replace(/\{\{1\}\}/gu, values.positionals[0] ?? ''),
  };
}

/** A registry that exposes one markdown command alongside the builtins. */
function registryWithMarkdown(command: LoadedMarkdownCommand): {
  readonly registry: CommandRegistryView;
  readonly markdown: ReadonlyMap<string, LoadedMarkdownCommand>;
} {
  const markdown = new Map<string, LoadedMarkdownCommand>([[command.frontmatter.name, command]]);
  const builtins = builtinOnlyRegistry().list();
  const registry: CommandRegistryView = {
    list: () => [
      ...builtins,
      {
        kind: 'markdown' as const,
        name: command.frontmatter.name,
        description: command.frontmatter.description,
      },
    ],
    get: (name: string) => {
      if (name === command.frontmatter.name) {
        return { kind: 'markdown' as const, name, description: command.frontmatter.description };
      }
      return builtins.find((entry) => entry.name === name);
    },
    markdownCommands: () => new Map(markdown),
  };
  return { registry, markdown };
}

const NO_MCP: McpStatusProvider = {
  statuses: () => [],
};

const NO_SKILLS: SkillStatusProvider = {
  list: () => [],
  active: () => [],
};

const NO_HOOKS: HooksStatusProvider = {
  events: () => [],
};

function router(input: Partial<CommandRouterInput> = {}): ReturnType<typeof createCommandRouter> {
  return createCommandRouter({
    registry: input.registry ?? builtinOnlyRegistry(),
    runtimeState: input.runtimeState ?? IDLE_RUNTIME_STATE,
    mcpStatus: input.mcpStatus ?? NO_MCP,
    skillStatus: input.skillStatus ?? NO_SKILLS,
    hooksStatus: input.hooksStatus ?? NO_HOOKS,
    markdownCommands: input.markdownCommands ?? new Map(),
  });
}

describe('CommandRouter.route', () => {
  it('returns null for non-slash input so it falls through to the conversation', async () => {
    expect(await router().route('normal question')).toBeNull();
    expect(await router().route('')).toBeNull();
    // A leading-slash token with leading whitespace is still a command; only
    // inputs whose first non-whitespace character is not `/` fall through.
    expect(await router().route('   plain text')).toBeNull();
  });

  it('returns null when the slash input is only whitespace', async () => {
    expect(await router().route('   ')).toBeNull();
  });

  it('routes /mcp reload to a reload effect without entering the Agent Loop', async () => {
    expect(await router().route('/mcp reload')).toEqual({ type: 'reload' });
  });

  it('routes /skill use <name> <task> to an activate-skill effect', async () => {
    expect(await router().route('/skill use review src')).toEqual({
      type: 'activate-skill',
      name: 'review',
      task: 'src',
    });
  });

  it('routes /skill use <name> with no task to an activate-skill effect without task', async () => {
    const effect = (await router().route('/skill use review')) as CommandEffect;
    expect(effect).toEqual({ type: 'activate-skill', name: 'review' });
    expect('task' in effect).toBe(false);
  });

  it('routes /skill disable <name> to a disable-skill effect', async () => {
    const effect = (await router().route('/skill disable review')) as CommandEffect;
    expect(effect.type).toBe('disable-skill');
    expect(effect.type === 'disable-skill' && effect.name).toBe('review');
  });

  it('routes /skill list to a display effect', async () => {
    const effect = (await router().route('/skill list')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('rejects /skill use with no name as a usage error', async () => {
    await expect(router().route('/skill use')).rejects.toBeInstanceOf(CommandParseError);
  });

  it('routes /mcp status to a display effect summarizing servers', async () => {
    const provider: McpStatusProvider = {
      statuses: () => [
        { id: 'demo', state: 'connected', toolCount: 3 },
        { id: 'broken', state: 'error', toolCount: 0 },
      ],
    };
    const effect = (await router({ mcpStatus: provider }).route('/mcp status')) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    const text = describeMcpStatus(provider.statuses());
    expect(effect.text).toBe(text);
    expect(effect.text).toContain('demo');
    expect(effect.text).toContain('connected');
    expect(effect.text).toContain('broken');
  });

  it('routes /mcp list to a display effect', async () => {
    const effect = (await router().route('/mcp list')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('routes /hooks status to a display effect', async () => {
    const provider: HooksStatusProvider = {
      events: () => [{ event: 'PreToolUse', id: 'audit', order: 0 }],
    };
    const effect = (await router({ hooksStatus: provider }).route(
      '/hooks status',
    )) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    expect(effect.text).toBe(describeHooksStatus(provider.events()));
    expect(effect.text).toContain('PreToolUse');
    expect(effect.text).toContain('audit');
  });

  it('routes /help to a display effect listing commands', async () => {
    const { registry, markdown } = registryWithMarkdown(markdownCommand('review', 'Review {{1}}.'));
    const effect = (await router({ registry, markdownCommands: markdown }).route(
      '/help',
    )) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    // The help text is computed from the registry's live list, so it includes
    // every builtin plus the markdown command.
    expect(effect.text).toBe(
      describeHelp({
        builtins: registry.list().filter((command) => command.kind === 'builtin'),
        markdown: registry.list().filter((command) => command.kind === 'markdown'),
      }),
    );
    expect(effect.text).toContain('review');
  });

  it('routes /clear (idle) to a clear effect', async () => {
    expect(await router().route('/clear')).toEqual({ type: 'clear' });
  });

  it('rejects an unknown builtin subcommand as a usage error', async () => {
    await expect(router().route('/mcp frobnicate')).rejects.toBeInstanceOf(CommandParseError);
    await expect(router().route('/skill frobnicate')).rejects.toBeInstanceOf(CommandParseError);
  });

  it('expands a markdown command into a submit effect', async () => {
    const { registry, markdown } = registryWithMarkdown(
      markdownCommand('review', 'Review {{1}}. Args: {{args}}.'),
    );
    const effect = (await router({ registry, markdownCommands: markdown }).route(
      '/review src/a.ts --focus security',
    )) as CommandEffect;
    expect(effect).toEqual({
      type: 'submit',
      message: 'Review src/a.ts. Args: src/a.ts --focus security.',
    });
  });

  it('rejects an unknown command as a display-less usage error', async () => {
    await expect(router().route('/does-not-exist')).rejects.toBeInstanceOf(CommandParseError);
  });

  it('markdown command shadowing a builtin still routes through markdown expansion', async () => {
    const override = markdownCommand('help', 'overridden {{args}}');
    const { registry, markdown } = registryWithMarkdown(override);
    const effect = (await router({ registry, markdownCommands: markdown }).route(
      '/help me',
    )) as CommandEffect;
    // {{args}} is the text after the command name, so it expands to "me".
    expect(effect).toEqual({ type: 'submit', message: 'overridden me' });
  });
});

describe('CommandRouter running/idle policy', () => {
  const RUNNING: CommandRuntimeState = { status: 'running' };

  it('allows help while running', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route('/help')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('allows /mcp list while running', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route('/mcp list')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('allows /mcp status while running', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route('/mcp status')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('allows /skill list while running', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route('/skill list')) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('allows /hooks status while running', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route(
      '/hooks status',
    )) as CommandEffect;
    expect(effect.type).toBe('display');
  });

  it('rejects /clear while running with a display error telling the user to cancel first', async () => {
    const effect = (await router({ runtimeState: RUNNING }).route('/clear')) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    expect(effect.text.toLowerCase()).toMatch(/cancel|running/);
  });

  it('still queues a reload while running (reload does not consume the pending message)', async () => {
    expect(await router({ runtimeState: RUNNING }).route('/mcp reload')).toEqual({
      type: 'reload',
    });
  });

  it('still queues /skill use while running (pending action slot)', async () => {
    const effect = await router({ runtimeState: RUNNING }).route('/skill use review src');
    expect(effect).toEqual({ type: 'activate-skill', name: 'review', task: 'src' });
  });

  it('still expands a markdown command while running into a pending submit', async () => {
    const { registry, markdown } = registryWithMarkdown(
      markdownCommand('review', 'Review {{args}}.'),
    );
    const effect = (await router({
      registry,
      markdownCommands: markdown,
      runtimeState: RUNNING,
    }).route('/review thing')) as CommandEffect;
    expect(effect).toEqual({ type: 'submit', message: 'Review thing.' });
  });
});

describe('describeMcpStatus', () => {
  it('reports a helpful message when no servers are configured', () => {
    const text = describeMcpStatus([]);
    expect(text.toLowerCase()).toContain('no mcp');
  });

  it('shows the original-to-local tool mapping for one server', () => {
    const text = describeMcpStatus([
      {
        id: 'github',
        state: 'ready',
        toolCount: 1,
        toolNames: [
          { originalName: 'search.code', localName: 'mcp__github__search_code__abcd1234' },
        ],
      },
    ]);

    expect(text).toContain('search.code -> mcp__github__search_code__abcd1234');
  });

  it('reports each server id, state and tool count', () => {
    const servers: readonly McpServerSummary[] = [
      { id: 'demo', state: 'connected', toolCount: 3 },
      { id: 'failed', state: 'error', toolCount: 0 },
    ];
    const text = describeMcpStatus(servers);
    expect(text).toContain('demo');
    expect(text).toContain('connected');
    expect(text).toContain('failed');
  });
});

describe('describeHelp', () => {
  it('lists builtin and markdown commands separately', () => {
    const summary: HelpSummary = {
      builtins: [
        { kind: 'builtin', name: 'help', description: 'List commands' },
        { kind: 'builtin', name: 'clear', description: 'Clear' },
      ],
      markdown: [
        { kind: 'markdown', name: 'review', description: 'Review', argumentHint: '<path>' },
      ],
    };
    const text = describeHelp(summary);
    expect(text).toContain('help');
    expect(text).toContain('clear');
    expect(text).toContain('review');
    expect(text.toLowerCase()).toContain('builtin');
    expect(text.toLowerCase()).toContain('custom');
  });
});

describe('describeHooksStatus', () => {
  it('reports no hooks when the list is empty', () => {
    expect(describeHooksStatus([]).toLowerCase()).toContain('no hook');
  });

  it('lists each hook event and id', () => {
    const hooks: readonly HookSummary[] = [{ event: 'PreToolUse', id: 'audit', order: 0 }];
    const text = describeHooksStatus(hooks);
    expect(text).toContain('PreToolUse');
    expect(text).toContain('audit');
  });
});

describe('skill status providers', () => {
  it('skill list display mentions skill names and descriptions', async () => {
    const skills: SkillStatusProvider = {
      list: () => [{ name: 'review', description: 'Review code' }],
      active: () => [],
    };
    const effect = (await router({ skillStatus: skills }).route('/skill list')) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    expect(effect.text).toContain('review');
    expect(effect.text).toContain('Review code');
  });

  it('skill list mentions active skills when present', async () => {
    const skills: SkillStatusProvider = {
      list: () => [{ name: 'review', description: 'Review code' }],
      active: () => ['review'],
    };
    const effect = (await router({ skillStatus: skills }).route('/skill list')) as CommandEffect;
    expect(effect.type).toBe('display');
    if (effect.type !== 'display') return;
    expect(effect.text.toLowerCase()).toContain('active');
  });
});
