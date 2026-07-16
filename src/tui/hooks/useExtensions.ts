import { useCallback, useMemo, useRef, useState } from 'react';
import type { CommandEffect } from '../../extensions/commands/types.js';
import {
  type CommandRouter,
  type CommandRouterInput,
  type CommandRuntimeState,
  createCommandRouter,
} from '../../extensions/commands/router.js';
import { CommandParseError } from '../../extensions/commands/parser.js';
import { createSessionExtensionState } from '../../extensions/skills/session-state.js';
import type { LoadedSkill } from '../../extensions/skills/types.js';
import type { SessionExtensionController } from '../../extensions/skills/session-state.js';
import type { ExtensionServerSummary } from '../components/ExtensionStatus.js';
import {
  type ConversationState,
  clearConversation,
  requestReload,
  showDisplay,
} from '../conversation-state.js';

/**
 * Read-only extension projection consumed by the TUI. The runtime builds this
 * from the active generation; it carries only the data the TUI needs. Skill
 * bodies reach the hook solely through {@link resolveSkill} for activation;
 * they never appear in {@link ExtensionStatusProjection} props (SPEC §13).
 */
export interface ExtensionProjection {
  /** Current generation id. */
  readonly generationId: number;
  /** Command router inputs derived from the active generation. */
  readonly routerInput: Omit<CommandRouterInput, 'runtimeState'>;
  /** Skill registry; resolves `activate-skill` names to their body. */
  resolveSkill(name: string): LoadedSkill | undefined;
  /** Active skill names for status display. */
  readonly activeSkillNames: readonly string[];
  /** Redacted MCP server summaries for the status component. */
  readonly serverSummaries: readonly ExtensionServerSummary[];
  /** Redacted notices from the most recently activated generation. */
  readonly notices: readonly string[];
  /** Redacted reason from the most recent failed reload. */
  readonly lastReloadError?: string;
}

/** Callbacks the extension hook uses to mutate conversation/session state. */
export interface ExtensionHandlers {
  /** Submits a normal (non-slash) message to the conversation. */
  submitMessage(message: string): void;
  /** Replaces the conversation state with `next`. */
  setState(next: ConversationState): void;
  /** Reads the latest conversation state (ref-backed, never stale). */
  getState(): ConversationState;
  /** Session skill controller; undefined disables skill activation. */
  readonly session?: SessionExtensionController;
  /** Triggers a runtime reload; undefined when no extension runtime is wired. */
  readonly reload?: () => Promise<readonly string[]>;
}

/** Translates a structured {@link CommandEffect} into conversation/session actions. */
interface EffectOutcome {
  /** Replacement conversation state, if the effect changed it. */
  readonly state: ConversationState | undefined;
  /** Pending skill activation to apply against the session. */
  readonly skillActivation: { readonly name: string; readonly body: string } | null;
  /** Skill name to disable in the session, if any. */
  readonly skillDisable: string | null;
  /** Whether the session should be reset to empty (clear). */
  readonly resetSession: boolean;
  /** Message to submit as the next pending turn, if any. */
  readonly submitMessage: string | null;
  /** Notice text surfaced to the user, if any. */
  readonly notice: string | null;
}

const NO_OUTCOME: EffectOutcome = {
  state: undefined,
  skillActivation: null,
  skillDisable: null,
  resetSession: false,
  submitMessage: null,
  notice: null,
};

/**
 * Splits input between the Slash Command router and the normal conversation.
 *
 * `submit` routes through the {@link CommandRouter}: a `null` effect (non-slash
 * input) falls through to {@link ExtensionHandlers.submitMessage}. Structured
 * effects mutate the conversation state atomically (SPEC §8.1, §8.3):
 *   - `display` → transient output, no submission;
 *   - `submit` → occupy the single pending-message slot;
 *   - `activate-skill` → update session state, then submit the task (or just
 *     display the activation result when no task is provided);
 *   - `clear` → idle-only reset;
 *   - `reload` → queue a pending generation without occupying the pending slot.
 */
export function useExtensions(projection: ExtensionProjection | null): {
  readonly submit: (input: string, handlers: ExtensionHandlers) => Promise<void>;
  readonly lastNotice: string | null;
} {
  const [lastNotice, setLastNotice] = useState<string | null>(null);
  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  const submit = useCallback(async (input: string, handlers: ExtensionHandlers): Promise<void> => {
    setLastNotice(null);
    const current = projectionRef.current;
    if (current === null) {
      handlers.submitMessage(input);
      return;
    }
    const router = buildRouter(current, handlers.getState());
    let effect: CommandEffect | null;
    try {
      effect = await router.route(input);
    } catch (error) {
      const message = error instanceof CommandParseError ? error.message : 'Command error';
      setLastNotice(message);
      return;
    }
    if (effect === null) {
      handlers.submitMessage(input);
      return;
    }
    const outcome = computeEffectOutcome(effect, handlers.getState(), current);
    if (outcome.notice !== null) setLastNotice(outcome.notice);
    if (outcome.resetSession) handlers.session?.replace(createSessionExtensionState());
    if (outcome.state !== undefined) handlers.setState(outcome.state);
    if (outcome.skillActivation !== null) {
      const session = handlers.session;
      if (session !== undefined) {
        try {
          session.activate(outcome.skillActivation);
        } catch (error) {
          setLastNotice(error instanceof Error ? error.message : 'Skill activation failed');
          return;
        }
      }
    }
    if (outcome.skillDisable !== null) {
      handlers.session?.disable(outcome.skillDisable);
    }
    if (effect.type === 'reload' && handlers.reload !== undefined) {
      // idle: fire reload immediately and surface notices.
      // running: requestReload already set pendingReload for deferred activation.
      const currentState = handlers.getState();
      if (currentState.status === 'idle') {
        try {
          const notices = await handlers.reload();
          if (notices.length > 0) setLastNotice(notices.join('\n'));
        } catch (error) {
          setLastNotice(error instanceof Error ? error.message : 'Reload failed');
        }
      }
    }
    if (outcome.submitMessage !== null) handlers.submitMessage(outcome.submitMessage);
  }, []);

  return useMemo(() => ({ submit, lastNotice }), [submit, lastNotice]);
}

/** Builds a CommandRouter pinned to the projection and runtime state. */
function buildRouter(projection: ExtensionProjection, state: ConversationState): CommandRouter {
  const runtimeState: CommandRuntimeState = {
    status: state.status,
    ...(state.pendingMessage !== null ? { hasPendingMessage: true } : {}),
  };
  return createCommandRouter({ ...projection.routerInput, runtimeState });
}

/** Pure translation of a {@link CommandEffect} into an {@link EffectOutcome}. */
function computeEffectOutcome(
  effect: CommandEffect,
  state: ConversationState,
  projection: ExtensionProjection,
): EffectOutcome {
  switch (effect.type) {
    case 'display':
      return { ...NO_OUTCOME, state: showDisplay(state, effect.text).state };
    case 'submit':
      return { ...NO_OUTCOME, submitMessage: effect.message };
    case 'reload':
      return { ...NO_OUTCOME, state: requestReload(state).state };
    case 'clear':
      return { ...NO_OUTCOME, state: clearConversation(state).state, resetSession: true };
    case 'activate-skill':
      return activateSkillOutcome(effect, state, projection);
    case 'disable-skill':
      return disableSkillOutcome(effect, state);
  }
}

/** Resolves a skill activation into a session mutation and optional submission. */
function activateSkillOutcome(
  effect: { readonly name: string; readonly task?: string },
  state: ConversationState,
  projection: ExtensionProjection,
): EffectOutcome {
  const skill = projection.resolveSkill(effect.name);
  if (skill === undefined) {
    return { ...NO_OUTCOME, notice: `Skill "${effect.name}" is not available` };
  }
  if (effect.task !== undefined) {
    return {
      ...NO_OUTCOME,
      skillActivation: { name: skill.name, body: skill.body },
      submitMessage: effect.task,
    };
  }
  return {
    ...NO_OUTCOME,
    skillActivation: { name: skill.name, body: skill.body },
    state: showDisplay(state, `Skill "${skill.name}" activated.`).state,
  };
}

/** Disables a skill in the session for subsequent turns (SPEC §9.2). */
function disableSkillOutcome(
  effect: { readonly name: string },
  state: ConversationState,
): EffectOutcome {
  return {
    ...NO_OUTCOME,
    skillDisable: effect.name,
    state: showDisplay(state, `Skill "${effect.name}" disabled for subsequent turns.`).state,
  };
}
