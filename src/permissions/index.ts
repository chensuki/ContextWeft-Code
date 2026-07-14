import type { ToolRegistryConfig } from '../core/tool-registry/types.js';
import { auditBashCommand } from './p3-bash-audit.js';

function bashCommand(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const command = (input as Readonly<Record<string, unknown>>).command;
  return typeof command === 'string' ? command : undefined;
}

/** Creates the P3 checker; registry snapshots enforce P1 membership first. */
export function createPermissionChecker(): ToolRegistryConfig['checkPermission'] {
  return (toolName, input) => {
    if (toolName !== 'Bash') return { allowed: true };
    const command = bashCommand(input);
    return command === undefined
      ? { allowed: false, reason: 'Invalid Bash command' }
      : auditBashCommand(command);
  };
}
