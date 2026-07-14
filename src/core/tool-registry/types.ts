import type { z } from 'zod';
import type { ToolResult } from '../types.js';
import type { ToolInputValidator } from './validator.js';

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: ToolInputValidator;
  readonly outputSchema: z.ZodTypeAny;
  readonly source: 'builtin' | 'skill' | `mcp:${string}`;
}

export interface ToolContext {
  readonly cwd: string;
  readonly abortSignal: AbortSignal;
}

export interface Tool {
  readonly spec: ToolSpec;
  run(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface PermissionDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface ToolRegistryConfig {
  readonly defaultTimeoutMs?: number;
  readonly checkPermission: (
    toolName: string,
    input: unknown,
    context: ToolContext,
  ) => PermissionDecision;
}
