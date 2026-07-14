import { z } from 'zod';
import type { ToolResult } from '../core/types.js';

export const TOOL_RESULT_SCHEMA = z.object({
  content: z.string(),
  is_error: z.boolean(),
  is_recoverable: z.boolean(),
  metadata: z.record(z.unknown()).optional(),
});

export function toolError(content: string, recoverable: boolean): ToolResult {
  return { content, is_error: true, is_recoverable: recoverable };
}

export function toolSuccess(content: string): ToolResult {
  return { content, is_error: false, is_recoverable: false };
}

export class ToolOperationError extends Error {
  readonly recoverable: boolean;

  constructor(message: string, recoverable: boolean) {
    super(message);
    this.name = 'ToolOperationError';
    this.recoverable = recoverable;
  }
}

/** Converts tool exceptions into the shared structured result. */
export function toolFailure(error: unknown): ToolResult {
  if (error instanceof ToolOperationError) return toolError(error.message, error.recoverable);
  return toolError(error instanceof Error ? error.message : String(error), false);
}

/** Truncates large tool output while retaining useful content from both ends. */
export function truncateResult(text: string, maxChars = 5_000): string {
  if (text.length <= maxChars) return text;
  const kept = Math.min(1_500, Math.floor((maxChars - 100) / 2));
  const omitted = text.length - kept * 2;
  return `${text.slice(0, kept)}\n...[truncated ${omitted} chars]...\n${text.slice(-kept)}`;
}
