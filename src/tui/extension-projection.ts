import type { HooksStatusProvider } from '../extensions/commands/builtins/hooks.js';
import type { McpStatusProvider } from '../extensions/commands/builtins/mcp.js';
import type { SkillStatusProvider } from '../extensions/commands/builtins/skill.js';
import { HOOK_EVENTS } from '../extensions/hooks/types.js';
import type { SessionExtensionController } from '../extensions/skills/session-state.js';
import type { ExtensionRuntime, RuntimeGeneration } from '../extensions/types.js';
import type { ExtensionProjection } from './hooks/useExtensions.js';

function createMcpStatus(generation: RuntimeGeneration): McpStatusProvider {
  return {
    statuses: () =>
      generation.mcpStatus.map((status) => ({
        id: status.id,
        state: status.state,
        toolCount: status.toolCount,
        toolNames: status.toolNames,
        ...(status.error !== undefined ? { detail: status.error } : {}),
      })),
  };
}

function createHooksStatus(generation: RuntimeGeneration): HooksStatusProvider {
  return {
    events: () =>
      HOOK_EVENTS.flatMap((event) =>
        generation.hooks.forEvent(event).map((hook) => ({ event, id: hook.id, order: hook.order })),
      ),
  };
}

/** Builds a display-safe TUI projection from the currently active generation. */
export function createExtensionProjection(
  runtime: ExtensionRuntime,
  session: SessionExtensionController,
): ExtensionProjection {
  const generation = runtime.currentGeneration;
  const sessionState = session.snapshot();
  const skillStatus: SkillStatusProvider = {
    list: () => generation.skills.list(),
    active: () => session.snapshot().activeSkillNames,
  };
  return Object.freeze({
    generationId: generation.id,
    routerInput: Object.freeze({
      registry: generation.commands,
      mcpStatus: createMcpStatus(generation),
      skillStatus,
      hooksStatus: createHooksStatus(generation),
      markdownCommands: generation.commands.markdownCommands(),
    }),
    resolveSkill: (name: string) => generation.skills.get(name),
    activeSkillNames: Object.freeze([...sessionState.activeSkillNames]),
    serverSummaries: Object.freeze(
      generation.mcpStatus.map((status) =>
        Object.freeze({
          id: status.id,
          transport: status.transport,
          state: status.state,
          toolCount: status.toolCount,
        }),
      ),
    ),
    notices: Object.freeze([...runtime.status.notices]),
    ...(runtime.status.lastReloadError !== undefined
      ? { lastReloadError: runtime.status.lastReloadError }
      : {}),
  });
}
