/**
 * Shared type definitions for the M2 Slash Command subsystem.
 *
 * These types intentionally keep the parser, template expander, markdown
 * loader and registry decoupled from the React/Agent-Loop layers. The router
 * (Task 6) consumes {@link CommandEffect} without ever importing tokenization
 * or file-loading internals, matching the boundary in `docs/M2/SPEC.md` §8.
 */

/**
 * Identifier grammar shared by Command/Skill/MCP/Hook IDs
 * (SPEC §6.3). The first character is alphanumeric to avoid leading-dash
 * ambiguity in flags, and the total length stays inside common CLI limits.
 */
export const COMMAND_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

/** Maximum size of a Markdown Command body before it is rejected (SPEC §8.4). */
export const MAX_COMMAND_BODY_BYTES = 64 * 1024;

/** Result of tokenizing a single user input string. */
export interface ParsedCommandInput {
  /** Lower-cased command name as it appears after the leading `/`. */
  readonly name: string;
  /** Positional argument values, in order of appearance. */
  readonly positionals: readonly string[];
  /** Named arguments keyed by flag name (without leading dashes). */
  readonly named: Readonly<Record<string, string>>;
  /** Raw argument text exactly as typed after the command name. */
  readonly args: string;
}

/** Values supplied to the template expander (SPEC §8.4). */
export interface CommandArgumentValues {
  readonly positionals: readonly string[];
  readonly named: Readonly<Record<string, string>>;
  readonly args: string;
}

/**
 * Structured effect a command produces instead of mutating UI state directly.
 *
 * The TUI/runner translate these effects; the router itself never touches
 * React setters or the Agent Loop (SPEC §8.1).
 */
export type CommandEffect =
  | { readonly type: 'display'; readonly text: string }
  | { readonly type: 'submit'; readonly message: string }
  | {
      readonly type: 'activate-skill';
      readonly name: string;
      readonly task?: string;
    }
  | { readonly type: 'disable-skill'; readonly name: string }
  | { readonly type: 'reload' }
  | { readonly type: 'clear' };

/** Frontmatter fields parsed from a Markdown Command file. */
export interface CommandFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
}

/** A Markdown Command that has been parsed but not yet expanded. */
export interface LoadedMarkdownCommand {
  readonly filePath: string;
  readonly frontmatter: CommandFrontmatter;
  /** Raw body (templates not yet expanded). */
  readonly body: string;
  /** Expands the body with parsed arguments, throwing on missing variables. */
  expand(argumentValues: CommandArgumentValues): string;
}

/**
 * Unified command shape returned by {@link CommandRegistryView}.
 *
 * `builtin` commands route via the Task 6 router; `markdown` commands expand
 * their body into a `submit` effect.
 */
export interface CommandDefinition {
  readonly kind: 'builtin' | 'markdown';
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
}

/** Read-only view over the merged command set for a generation. */
export interface CommandRegistryView {
  list(): readonly CommandDefinition[];
  get(name: string): CommandDefinition | undefined;
  /** Returns the resolved Markdown Commands, including bodies for expansion. */
  markdownCommands(): ReadonlyMap<string, LoadedMarkdownCommand>;
}
