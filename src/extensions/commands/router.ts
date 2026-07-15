import { parseCommandInput, CommandParseError } from './parser.js';
import type {
  CommandDefinition,
  CommandEffect,
  CommandRegistryView,
  LoadedMarkdownCommand,
} from './types.js';
import { describeClearRunningError } from './builtins/clear.js';
import { describeHelp, type HelpSummary } from './builtins/help.js';
import {
  describeMcpStatus,
  type McpStatusProvider,
  type McpServerSummary,
} from './builtins/mcp.js';
import {
  describeSkillStatus,
  type SkillStatusProvider,
} from './builtins/skill.js';
import {
  describeHooksStatus,
  type HooksStatusProvider,
} from './builtins/hooks.js';

/**
 * Read-only snapshot of the conversation/turn state the router needs to enforce
 * the running/idle policy (SPEC §8.3).
 *
 * `status` is the only mandatory field today; additional fields (e.g. whether a
 * pending message already occupies the slot) can be added later without
 * changing call sites because the interface is structural.
 */
export interface CommandRuntimeState {
  readonly status: 'idle' | 'running';
  /** True when the single pending-message slot is already occupied. */
  readonly hasPendingMessage?: boolean;
}

/** Convenience constant for the common idle case. */
export const IDLE_RUNTIME_STATE: CommandRuntimeState = Object.freeze({ status: 'idle' });

/** Inputs accepted by {@link createCommandRouter}. */
export interface CommandRouterInput {
  /** Merged command registry for the active generation. */
  readonly registry: CommandRegistryView;
  /** Conversation/turn state used by the running/idle policy. */
  readonly runtimeState: CommandRuntimeState;
  /** MCP status projection for `/mcp` commands. */
  readonly mcpStatus: McpStatusProvider;
  /** Skill status projection for `/skill` commands. */
  readonly skillStatus: SkillStatusProvider;
  /** Hooks status projection for `/hooks status`. */
  readonly hooksStatus: HooksStatusProvider;
  /**
   * Markdown Command bodies keyed by name. The registry only exposes
   * {@link CommandDefinition}; the router needs the loaded command to expand
   * templates into a `submit` effect.
   */
  readonly markdownCommands: ReadonlyMap<string, LoadedMarkdownCommand>;
}

/** Subcommands accepted by `/mcp`. */
type McpSubcommand = 'list' | 'status' | 'reload';

/** Subcommands accepted by `/skill`. */
type SkillSubcommand = 'list' | 'use' | 'disable';

/**
 * Routes slash-command input to a structured {@link CommandEffect}.
 *
 * The router never calls React, the Agent Loop, or a real MCP client. It only
 * inspects the read-only generation projections and returns an effect; the TUI
 * layer interprets the effect (SPEC §8.1, §12). Returns `null` for non-slash
 * input so the caller can fall through to normal conversation submission.
 */
export class CommandRouter {
  private readonly registry: CommandRegistryView;
  private readonly runtimeState: CommandRuntimeState;
  private readonly mcpStatus: McpStatusProvider;
  private readonly skillStatus: SkillStatusProvider;
  private readonly hooksStatus: HooksStatusProvider;
  private readonly markdownCommands: ReadonlyMap<string, LoadedMarkdownCommand>;

  constructor(input: CommandRouterInput) {
    this.registry = input.registry;
    this.runtimeState = input.runtimeState;
    this.mcpStatus = input.mcpStatus;
    this.skillStatus = input.skillStatus;
    this.hooksStatus = input.hooksStatus;
    this.markdownCommands = input.markdownCommands;
  }

  /**
   * Parses and routes `input`. Throws {@link CommandParseError} for malformed
   * input or unknown commands; the message contains only the command name and a
   * usage hint, never other user-supplied text.
   */
  async route(input: string): Promise<CommandEffect | null> {
    const parsed = parseCommandInput(input);
    if (parsed === null) return null;

    const definition = this.registry.get(parsed.name);
    if (definition === undefined) {
      throw new CommandParseError(`Unknown command "${parsed.name}". Usage: /${parsed.name} ...`, parsed.name);
    }
    if (definition.kind === 'markdown') {
      return this.routeMarkdown(parsed.name, parsed.positionals, parsed.named, parsed.args);
    }
    return this.routeBuiltin(parsed.name, parsed.positionals);
  }

  /** Expands a Markdown Command into a `submit` effect. */
  private routeMarkdown(
    name: string,
    positionals: readonly string[],
    named: Readonly<Record<string, string>>,
    args: string,
  ): CommandEffect {
    const command = this.markdownCommands.get(name);
    if (command === undefined) {
      throw new CommandParseError(`Command "${name}" is not available.`, name);
    }
    const message = command.expand({ positionals, named, args });
    return { type: 'submit', message };
  }

  /** Dispatches a built-in command to its handler. */
  private routeBuiltin(name: string, positionals: readonly string[]): CommandEffect {
    switch (name) {
      case 'help':
        return this.routeHelp();
      case 'clear':
        return this.routeClear();
      case 'mcp':
        return this.routeMcp(positionals);
      case 'skill':
        return this.routeSkill(positionals);
      case 'hooks':
        return this.routeHooks(positionals);
      default:
        throw new CommandParseError(`Unknown command "${name}".`, name);
    }
  }

  /** `/help` lists built-in and Markdown Commands (SPEC §8.2). */
  private routeHelp(): CommandEffect {
    const all = this.registry.list();
    const summary: HelpSummary = {
      builtins: all.filter((command) => command.kind === 'builtin'),
      markdown: all.filter((command) => command.kind === 'markdown'),
    };
    return { type: 'display', text: describeHelp(summary) };
  }

  /** `/clear` clears the session; rejected while running (SPEC §8.3). */
  private routeClear(): CommandEffect {
    if (this.runtimeState.status === 'running') {
      return { type: 'display', text: describeClearRunningError() };
    }
    return { type: 'clear' };
  }

  /** `/mcp list|status [server]|reload` (SPEC §8.2). */
  private routeMcp(positionals: readonly string[]): CommandEffect {
    const subcommand = readMcpSubcommand(positionals);
    switch (subcommand) {
      case 'reload':
        return { type: 'reload' };
      case 'status':
      case 'list': {
        // EVAL-008: /mcp status <server> filters to one server.
        const serverArg = positionals[1];
        return this.describeMcp(serverArg);
      }
      default:
        return this.describeMcp();
    }
  }

  /** Renders the MCP status display from the redacted projection. */
  private describeMcp(filterServer?: string): CommandEffect {
    let servers: readonly McpServerSummary[] = this.mcpStatus.statuses();
    if (filterServer !== undefined && filterServer.length > 0) {
      servers = servers.filter((s) => s.id === filterServer);
      if (servers.length === 0) {
        return { type: 'display', text: `No MCP server named "${filterServer}".` };
      }
    }
    return { type: 'display', text: describeMcpStatus(servers) };
  }

  /** `/skill list|use <name> [task]|disable <name>` (SPEC §8.2). */
  private routeSkill(positionals: readonly string[]): CommandEffect {
    const subcommand = readSkillSubcommand(positionals);
    switch (subcommand) {
      case 'list':
        return this.describeSkillList();
      case 'use':
        return this.routeSkillUse(positionals.slice(1));
      case 'disable':
        return this.routeSkillDisable(positionals.slice(1));
      default:
        return this.describeSkillList();
    }
  }

  /** Renders the discovered and active skills. */
  private describeSkillList(): CommandEffect {
    return {
      type: 'display',
      text: describeSkillStatus(this.skillStatus.list(), this.skillStatus.active()),
    };
  }

  /** `/skill use <name> [task]` queues an activate-skill effect (SPEC §8.3). */
  private routeSkillUse(rest: readonly string[]): CommandEffect {
    const name = rest[0];
    if (name === undefined || name.length === 0) {
      throw new CommandParseError('Usage: /skill use <name> [task]', 'skill');
    }
    const task = rest[1];
    if (task !== undefined) {
      return { type: 'activate-skill', name, task };
    }
    return { type: 'activate-skill', name };
  }

  /** `/skill disable <name>` affects only future turns (SPEC §9.2). */
  private routeSkillDisable(rest: readonly string[]): CommandEffect {
    const name = rest[0];
    if (name === undefined || name.length === 0) {
      throw new CommandParseError('Usage: /skill disable <name>', 'skill');
    }
    return { type: 'disable-skill', name };
  }

  /** `/hooks status` renders the redacted Hook projection. */
  private routeHooks(positionals: readonly string[]): CommandEffect {
    if (positionals.length > 0 && positionals[0] !== 'status') {
      throw new CommandParseError('Usage: /hooks status', 'hooks');
    }
    return { type: 'display', text: describeHooksStatus(this.hooksStatus.events()) };
  }
}

/**
 * Factory that builds a {@link CommandRouter}. Provided as a convenience so
 * callers can use a plain function call instead of `new` while keeping the
 * router state on the instance.
 */
export function createCommandRouter(input: CommandRouterInput): CommandRouter {
  return new CommandRouter(input);
}

/** Reads the `/mcp` subcommand, defaulting to `status`-like display. */
function readMcpSubcommand(positionals: readonly string[]): McpSubcommand | undefined {
  const first = positionals[0];
  if (first === undefined) return 'list';
  if (first === 'list' || first === 'status' || first === 'reload') return first;
  throw new CommandParseError(`Unknown /mcp subcommand "${first}". Usage: /mcp list|status [server]|reload`, 'mcp');
}

/** Reads the `/skill` subcommand. */
function readSkillSubcommand(positionals: readonly string[]): SkillSubcommand | undefined {
  const first = positionals[0];
  if (first === undefined) return 'list';
  if (first === 'list' || first === 'use' || first === 'disable') return first;
  throw new CommandParseError(
    `Unknown /skill subcommand "${first}". Usage: /skill list|use <name> [task]|disable <name>`,
    'skill',
  );
}
