/**
 * Builds the execution-time {@link HookRegistryView} from a merged extension
 * config (SPEC §11.1).
 *
 * The config layer (`HookConfigByEvent`) is keyed by event → id and carries
 * only raw command/order/timeout values. The loader resolves those into
 * {@link HookDefinition}s and freezes a deterministic per-event ordering
 * (ascending `order`, then ascending id) so the runner and `/hooks status`
 * agree on execution sequence. No deep copy of the command string is needed:
 * the merged config is already frozen by the config loader, and we only
 * surface references here.
 */
import type { HookConfig, HookConfigByEvent } from '../config/types.js';
import {
  HOOK_EVENTS,
  type HookDefinition,
  type HookEvent,
  type HookRegistryView,
} from './types.js';

export type { HookRegistryView } from './types.js';

/** Resolves a single config entry into an executable Hook definition. */
function toDefinition(id: string, event: HookEvent, config: HookConfig): HookDefinition {
  return {
    id,
    event,
    command: config.command,
    order: config.order ?? 0,
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
  };
}

/** Stable ordering: ascending order, then ascending id (SPEC §11.1). */
function compareHooks(a: HookDefinition, b: HookDefinition): number {
  if (a.order !== b.order) return a.order - b.order;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Collects definitions for one event, sorted for deterministic execution. */
function definitionsForEvent(
  event: HookEvent,
  record: Readonly<Record<string, HookConfig>>,
): readonly HookDefinition[] {
  const entries = Object.entries(record).map(([id, config]) =>
    toDefinition(id, event, config),
  );
  return Object.freeze(entries.sort(compareHooks));
}

/**
 * Builds a frozen {@link HookRegistryView} for a generation.
 *
 * The view stores a precomputed, sorted snapshot per event so repeated lookups
 * during a Turn never re-sort. It shares no mutable state with the input
 * config: callers may reload the config afterwards without affecting a
 * generation's resolved Hook set.
 *
 * @param hooks - Merged Hook configuration from {@link mergeExtensionConfigs}.
 */
export function createHookRegistry(hooks: HookConfigByEvent): HookRegistryView {
  const byEvent = new Map<HookEvent, readonly HookDefinition[]>();
  for (const event of HOOK_EVENTS) {
    byEvent.set(event, definitionsForEvent(event, hooks[event]));
  }
  return Object.freeze({
    forEvent: (event: HookEvent): readonly HookDefinition[] => byEvent.get(event) ?? [],
    isEmpty: (): boolean =>
      HOOK_EVENTS.every((event) => (byEvent.get(event) ?? []).length === 0),
  });
}
