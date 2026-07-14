import type { PermissionDecision } from '../core/tool-registry/types.js';

/** Applies the P1 registered-tool allowlist. */
export function checkToolWhitelist(
  toolName: string,
  allowed: ReadonlySet<string>,
): PermissionDecision {
  return allowed.has(toolName)
    ? { allowed: true }
    : { allowed: false, reason: 'Permission denied: tool not registered' };
}
