import { z } from 'zod';
import { createZodValidator } from '../../core/tool-registry/validator.js';
import type { Tool, ToolContext } from '../../core/tool-registry/types.js';
import type { ToolResult } from '../../core/types.js';
import { TOOL_RESULT_SCHEMA } from '../../tools/_utils.js';
import type { SessionExtensionController } from './session-state.js';
import type { SkillRegistryView } from './types.js';

const INPUT_SCHEMA = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u, 'name must match the skill identifier grammar'),
});

type UseSkillInput = z.infer<typeof INPUT_SCHEMA>;

export interface UseSkillToolDeps {
  readonly registry: SkillRegistryView;
  readonly session: SessionExtensionController;
}

function ok(body: string): ToolResult {
  return { content: body, is_error: false, is_recoverable: false };
}

function failure(content: string, recoverable: boolean): ToolResult {
  return { content, is_error: true, is_recoverable: recoverable };
}

/**
 * Runs the UseSkill tool body, factored out so the {@link Tool} wrapper stays
 * a thin adapter. The skill body is returned as the tool result so the current
 * turn can use it immediately; the activation only affects *later* turns
 * because {@link composeTurnContext} reads a snapshot taken before this call.
 */
async function runUseSkill(
  input: UseSkillInput,
  deps: UseSkillToolDeps,
): Promise<ToolResult> {
  const skill = deps.registry.get(input.name);
  if (!skill) {
    return failure(
      `Skill "${input.name}" is not available. Use /skill list to see installed skills.`,
      true,
    );
  }
  try {
    deps.session.activate({ name: skill.name, body: skill.body });
  } catch (error) {
    // Activation errors (count/body limits) are recoverable: the session state
    // is unchanged, the LLM may disable another skill and retry.
    const reason = error instanceof Error ? error.message : 'activation failed';
    return failure(`Cannot activate skill "${skill.name}": ${reason}`, true);
  }
  return ok(skill.body);
}

/**
 * Creates the built-in {@link Tool} that activates a Skill (SPEC §9.2).
 *
 * `source` is `'skill'` so the ToolRegistry can audit it alongside MCP tools.
 * The {@link SessionExtensionController} is captured in the factory closure:
 * this keeps the generic {@link ToolContext} free of skill-specific state and
 * avoids any module-level mutable singleton.
 */
export function createUseSkillTool(deps: UseSkillToolDeps): Tool {
  return {
    spec: {
      name: 'UseSkill',
      description:
        'Activates a SKILL.md skill for the current session and returns its body as the tool result. ' +
        'The body is injected into subsequent turn context; pass the skill name from /skill list.',
      input: createZodValidator(INPUT_SCHEMA),
      outputSchema: TOOL_RESULT_SCHEMA,
      source: 'skill',
    },
    run: (input: unknown, _context: ToolContext): Promise<ToolResult> =>
      runUseSkill(input as UseSkillInput, deps),
  };
}
