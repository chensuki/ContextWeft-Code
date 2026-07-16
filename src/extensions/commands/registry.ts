import { CommandParseError } from './parser.js';
import { loadMarkdownCommands, type LoadMarkdownCommandsInput } from './markdown-loader.js';
import type { CommandDefinition, CommandRegistryView, LoadedMarkdownCommand } from './types.js';

/**
 * Names of built-in commands shipped with the CLI (SPEC §8.2).
 *
 * These are matched case-insensitively through the parser, so they are stored
 * in canonical lowercase form. The list is the single source of truth for the
 * builtin-override authorization check (SPEC §8.4).
 */
export const BUILTIN_COMMAND_NAMES = ['help', 'clear', 'mcp', 'skill', 'hooks'] as const;

const BUILTIN_NAME_SET: ReadonlySet<string> = new Set(BUILTIN_COMMAND_NAMES);

/** Describes a builtin command for registry listing. */
export interface BuiltinCommandEntry {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
}

const DEFAULT_BUILTIN_ENTRIES: readonly BuiltinCommandEntry[] = [
  { name: 'help', description: 'List available commands and skills' },
  { name: 'clear', description: 'Clear the in-memory conversation and active skills' },
  {
    name: 'mcp',
    description: 'Inspect, list, and reload MCP servers',
    argumentHint: 'list|status [server]|reload',
  },
  {
    name: 'skill',
    description: 'List, activate, or disable skills',
    argumentHint: 'list|use <name> [task]|disable <name>',
  },
  { name: 'hooks', description: 'Show configured lifecycle hooks', argumentHint: 'status' },
];

/** Inputs accepted by {@link createCommandRegistry}. */
export interface CreateCommandRegistryInput extends LoadMarkdownCommandsInput {
  /** Project-authorized builtin names that a Markdown Command may override. */
  readonly allowCommandOverrides: readonly string[];
  /**
   * Override of the default builtin entries; used by tests to vary the builtin
   * set without rewriting this module. Production callers omit this field.
   */
  readonly builtinEntries?: readonly BuiltinCommandEntry[];
}

function toDefinition(entry: BuiltinCommandEntry): CommandDefinition {
  return Object.freeze({
    kind: 'builtin' as const,
    name: entry.name,
    description: entry.description,
    ...(entry.argumentHint !== undefined ? { argumentHint: entry.argumentHint } : {}),
  });
}

function toMarkdownDefinition(command: LoadedMarkdownCommand): CommandDefinition {
  return Object.freeze({
    kind: 'markdown' as const,
    name: command.frontmatter.name,
    description: command.frontmatter.description,
    ...(command.frontmatter.argumentHint !== undefined
      ? { argumentHint: command.frontmatter.argumentHint }
      : {}),
  });
}

/** Selects the markdown entries that belong to a single layer by directory. */
function filterByDirectory(
  commands: readonly LoadedMarkdownCommand[],
  directory: string,
): readonly LoadedMarkdownCommand[] {
  if (!directory) return [];
  const prefix = `${directory}`;
  return commands.filter((command) => command.filePath.startsWith(prefix));
}

/** Throws when two commands share a name within the same layer. */
function rejectDuplicates(commands: readonly LoadedMarkdownCommand[], layer: string): void {
  const seen = new Set<string>();
  for (const command of commands) {
    if (seen.has(command.frontmatter.name)) {
      throw new CommandParseError(
        `Duplicate command "${command.frontmatter.name}" in ${layer} commands`,
      );
    }
    seen.add(command.frontmatter.name);
  }
}

/** Enforces the builtin-override policy (SPEC §8.4). */
function assertOverrideAllowed(
  command: LoadedMarkdownCommand,
  allowCommandOverrides: readonly string[],
  layer: string,
): void {
  if (!BUILTIN_NAME_SET.has(command.frontmatter.name)) return;
  const allowed = allowCommandOverrides.includes(command.frontmatter.name);
  if (!allowed) {
    throw new CommandParseError(
      `"${command.frontmatter.name}" is a builtin and is not authorized for override in ${layer} commands`,
    );
  }
}

/**
 * Builds a frozen {@link CommandRegistryView} for one generation.
 *
 * Resolution order (SPEC §8.4):
 *   1. project-level Markdown overrides user-level Markdown overrides builtin;
 *   2. a Markdown Command may shadow a builtin only when its name appears in
 *      the project-level `allowCommandOverrides` list;
 *   3. user-level configuration may never override a builtin, even if the
 *      project authorizes the name.
 */
export async function createCommandRegistry(
  input: CreateCommandRegistryInput,
): Promise<CommandRegistryView> {
  const loaded = await loadMarkdownCommands(input);
  const userCommands = filterByDirectory(loaded, input.userCommands);
  const projectCommands = filterByDirectory(loaded, input.projectCommands);

  rejectDuplicates(userCommands, 'user');
  rejectDuplicates(projectCommands, 'project');
  for (const command of userCommands) {
    assertOverrideAllowed(command, [], 'user');
  }
  for (const command of projectCommands) {
    assertOverrideAllowed(command, input.allowCommandOverrides, 'project');
  }

  const builtinEntries = input.builtinEntries ?? DEFAULT_BUILTIN_ENTRIES;
  const byName = new Map<string, CommandDefinition>();
  const markdownByName = new Map<string, LoadedMarkdownCommand>();
  for (const entry of builtinEntries) byName.set(entry.name, toDefinition(entry));
  for (const command of userCommands) {
    byName.set(command.frontmatter.name, toMarkdownDefinition(command));
    markdownByName.set(command.frontmatter.name, command);
  }
  for (const command of projectCommands) {
    byName.set(command.frontmatter.name, toMarkdownDefinition(command));
    markdownByName.set(command.frontmatter.name, command);
  }

  const list = Object.freeze([...byName.values()]);
  return Object.freeze({
    list: () => list,
    get: (name: string): CommandDefinition | undefined => byName.get(name),
    markdownCommands: () => new Map(markdownByName),
  });
}
