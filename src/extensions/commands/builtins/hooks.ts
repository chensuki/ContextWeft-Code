/**
 * Read-only Hook status projection consumed by `/hooks status`.
 *
 * Only the event name, id and order are exposed: Hook stdin, command lines and
 * environment must never reach the display surface (SPEC §13).
 */
export interface HookSummary {
  readonly event: string;
  readonly id: string;
  readonly order: number;
}

/** Supplies the Hook projection for the active generation. */
export interface HooksStatusProvider {
  events(): readonly HookSummary[];
}

/** Sorts hooks by order then id so the display is deterministic across reloads. */
function sortByOrderThenId(hooks: readonly HookSummary[]): readonly HookSummary[] {
  return [...hooks].sort((a, b) =>
    a.order === b.order ? a.id.localeCompare(b.id) : a.order - b.order,
  );
}

/**
 * Renders the `/hooks status` display.
 *
 * The projection is already redacted by the runtime; this function only formats
 * the stable fields, so no Hook command body can leak into the output.
 */
export function describeHooksStatus(hooks: readonly HookSummary[]): string {
  if (hooks.length === 0) {
    return 'No hooks configured.';
  }
  const sorted = sortByOrderThenId(hooks);
  const byEvent = new Map<string, string[]>();
  for (const hook of sorted) {
    const list = byEvent.get(hook.event) ?? [];
    list.push(hook.id);
    byEvent.set(hook.event, list);
  }
  const lines: string[] = ['Lifecycle hooks:'];
  for (const [event, ids] of byEvent) {
    lines.push(`  ${event}: ${ids.join(', ')}`);
  }
  return lines.join('\n');
}
