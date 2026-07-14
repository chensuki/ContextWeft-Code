import type { PermissionDecision } from '../core/tool-registry/types.js';

const DANGEROUS_PATTERNS: readonly RegExp[] = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-rf|-fr)\s+\//i,
  /\bsudo\b/i,
  /\bcurl\b.*\|\s*(ba)?sh\b/i,
  /\bwget\b.*\|\s*(ba)?sh\b/i,
  /\bchmod\s+777\b/i,
  /\bdd\s+if=/i,
  /\bmkfs\b/i,
  /:\(\)\s*\{\s*:\|:&\s*}\s*;\s*:/,
];

/** Applies the M1 P3 dangerous-command denylist. */
export function auditBashCommand(command: string): PermissionDecision {
  return DANGEROUS_PATTERNS.some((pattern) => pattern.test(command))
    ? { allowed: false, reason: 'Dangerous command blocked by P3 policy' }
    : { allowed: true };
}
