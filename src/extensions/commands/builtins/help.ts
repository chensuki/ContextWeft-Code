import type { CommandDefinition } from '../types.js';

/**
 * Help view over the command set the router can route for the current
 * generation. Built-ins and Markdown Commands are kept in separate buckets so
 * the rendered text can lead with the stable built-in set and follow with the
 * user/project-supplied commands (SPEC §12: `/help` dynamically lists built-in
 * and Markdown Commands).
 */
export interface HelpSummary {
  readonly builtins: readonly CommandDefinition[];
  readonly markdown: readonly CommandDefinition[];
}

/** Renders one command line, appending the argument hint when present. */
function renderLine(command: CommandDefinition): string {
  const hint = command.argumentHint !== undefined ? ` ${command.argumentHint}` : '';
  return `  /${command.name}${hint} — ${command.description}`;
}

/**
 * Renders the `/help` text shown to the user.
 *
 * Built-ins always lead so the user sees the stable surface first; Markdown
 * Commands follow under a distinct heading so project-supplied commands are
 * visually separated. An empty Markdown section is omitted rather than rendered
 * as an empty list.
 */
export function describeHelp(summary: HelpSummary): string {
  const lines: string[] = ['Builtin commands:'];
  for (const command of summary.builtins) lines.push(renderLine(command));
  if (summary.markdown.length > 0) {
    lines.push('Custom commands:');
    for (const command of summary.markdown) lines.push(renderLine(command));
  }
  return lines.join('\n');
}
