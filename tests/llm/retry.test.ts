import { describe, expect, it } from 'vitest';
import {
  AuthError,
  ContextLimitError,
  mapSdkError,
  RateLimitError,
  StreamIdleTimeoutError,
} from '../../src/llm/errors.js';
import { withPreStreamRetry } from '../../src/llm/retry.js';
import type { LlmClient, LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

const REQUEST = {
  systemPrompt: 'system',
  messages: [],
  tools: [],
  maxOutputTokens: 10,
  abortSignal: new AbortController().signal,
} satisfies LlmStreamRequest;

async function collect(client: LlmClient, request = REQUEST): Promise<readonly LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of client.stream(request)) {
    events.push(event);
  }
  return events;
}

describe('mapSdkError', () => {
  it('maps authentication, rate limit, and context errors without response bodies', () => {
    const auth = mapSdkError({ status: 401, message: 'body with secret' }, 'glm');
    const rate = mapSdkError({ status: 429, request_id: 'req-1' }, 'anthropic');
    const context = mapSdkError({ status: 400, message: 'context length exceeded' }, 'minimax');

    expect(auth).toBeInstanceOf(AuthError);
    expect(auth.message).toBe('Authentication failed for provider glm');
    expect(rate).toBeInstanceOf(RateLimitError);
    expect(rate).toMatchObject({ retryable: true, recoverable: true, requestId: 'req-1' });
    expect(context).toBeInstanceOf(ContextLimitError);
    expect(context.recoverable).toBe(true);
    expect(context.message).toMatch(/shorten.*new session/i);
  });
});

describe('withPreStreamRetry', () => {
  it('retries retryable failures before the first stream event', async () => {
    let attempts = 0;
    const client: LlmClient = {
      async *stream() {
        attempts += 1;
        if (attempts < 3) {
          throw new RateLimitError('limited', { retryable: true, recoverable: true });
        }
        yield { type: 'text_delta', text: 'ok' };
      },
    };
    const retrying = withPreStreamRetry(client, {
      maxRetries: 3,
      delay: async () => undefined,
      random: () => 0.5,
    });

    expect(await collect(retrying)).toEqual([{ type: 'text_delta', text: 'ok' }]);
    expect(attempts).toBe(3);
  });

  it('does not retry after any stream event has been observed', async () => {
    let attempts = 0;
    const client: LlmClient = {
      async *stream() {
        attempts += 1;
        yield { type: 'text_delta', text: 'partial' };
        throw new StreamIdleTimeoutError(120_000, 'anthropic');
      },
    };
    const retrying = withPreStreamRetry(client, {
      maxRetries: 3,
      delay: async () => undefined,
      random: () => 0.5,
    });

    await expect(collect(retrying)).rejects.toThrow('idle timeout');
    expect(attempts).toBe(1);
  });

  it('retries an idle timeout emitted before the first stream event', async () => {
    let attempts = 0;
    const client: LlmClient = {
      async *stream() {
        attempts += 1;
        if (attempts === 1) {
          yield { type: 'error', error: new StreamIdleTimeoutError(120_000, 'anthropic') };
          return;
        }
        yield { type: 'text_delta', text: 'recovered' };
      },
    };
    const retrying = withPreStreamRetry(client, {
      maxRetries: 1,
      delay: async () => undefined,
    });

    expect(await collect(retrying)).toEqual([{ type: 'text_delta', text: 'recovered' }]);
    expect(attempts).toBe(2);
  });

  it('never retries an aborted request', async () => {
    let attempts = 0;
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const client: LlmClient = {
      async *stream() {
        attempts += 1;
        yield await Promise.reject(new RateLimitError('limited', { retryable: true }));
      },
    };
    const retrying = withPreStreamRetry(client, {
      maxRetries: 3,
      delay: async () => undefined,
      random: () => 0.5,
    });

    await expect(collect(retrying, { ...REQUEST, abortSignal: controller.signal })).rejects.toThrow(
      'cancelled',
    );
    expect(attempts).toBe(0);
  });
});
