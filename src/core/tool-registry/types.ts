import type { z } from 'zod';
import type { ToolResult } from '../types.js';

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodTypeAny;
  readonly outputSchema: z.ZodTypeAny;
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
