import { LLMError } from './errors.js';
import type { LlmClient, LlmStreamRequest } from './types.js';

export interface RetryPolicy {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly random?: () => number;
  readonly delay?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('LLM request cancelled');
}

function defaultDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(error: unknown, attempt: number, base: number, random: () => number): number {
  if (error instanceof LLMError && error.retryAfterMs !== undefined) {
    return error.retryAfterMs;
  }
  return base * 2 ** attempt * (0.5 + random());
}

function isRetryable(error: unknown): boolean {
  return error instanceof LLMError && error.retryable;
}

async function* retryStream(client: LlmClient, request: LlmStreamRequest, policy: RetryPolicy) {
  const maxRetries = policy.maxRetries ?? 3;
  const base = policy.baseDelayMs ?? 250;
  const random = policy.random ?? Math.random;
  const delay = policy.delay ?? defaultDelay;
  let retries = 0;
  while (true) {
    if (request.abortSignal.aborted) throw abortReason(request.abortSignal);
    let started = false;
    let failure: unknown;
    try {
      for await (const event of client.stream(request)) {
        if (!started && event.type === 'error' && event.error.retryable) {
          failure = event.error;
          break;
        }
        started = true;
        yield event;
      }
      if (failure === undefined) return;
    } catch (error) {
      failure = error;
    }
    if (started || !isRetryable(failure) || retries >= maxRetries) throw failure;
    const milliseconds = retryDelay(failure, retries, base, random);
    retries += 1;
    await delay(milliseconds, request.abortSignal);
  }
}

/** Decorates a single-attempt client with retry limited to the pre-stream phase. */
export function withPreStreamRetry(client: LlmClient, policy: RetryPolicy = {}): LlmClient {
  return { stream: (request) => retryStream(client, request, policy) };
}
