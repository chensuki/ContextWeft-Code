import type { Message } from '../types.js';

/** Builds the hidden, turn-local runtime facts sent immediately before the user message. */
export function buildRuntimeContext(input: {
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
}): Message {
  return {
    role: 'user',
    visibility: 'internal',
    content: `<runtime_context>\ncwd: ${input.cwd}\nplatform: ${input.platform}\n</runtime_context>`,
  };
}
