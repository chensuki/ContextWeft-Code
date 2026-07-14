import type { ToolRegistryConfig } from '../core/tool-registry/types.js';
import { checkToolWhitelist } from './p1-whitelist.js';
import { auditBashCommand } from './p3-bash-audit.js';

function bashCommand(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? command : undefined;
}

/** Creates the mandatory P1/P3 checker injected into ToolRegistry. */
export function createPermissionChecker(
  allowedTools: readonly string[],
): ToolRegistryConfig['checkPermission'] {
  const allowed = new Set(allowedTools);
  return (toolName, input) => {
    const whitelist = checkToolWhitelist(toolName, allowed);
    if (!whitelist.allowed || toolName !== 'Bash') return whitelist;
    const command = bashCommand(input);
    return command === undefined
      ? { allowed: false, reason: 'Invalid Bash command' }
      : auditBashCommand(command);
  };
}
