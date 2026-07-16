import type { LlmProvider } from './types.js';

export interface LLMErrorOptions {
  readonly recoverable?: boolean | undefined;
  readonly retryable?: boolean | undefined;
  readonly status?: number | undefined;
  readonly provider?: LlmProvider | undefined;
  readonly requestId?: string | undefined;
  readonly retryAfterMs?: number | undefined;
  readonly cause?: unknown;
}

/** Base error exposed by the SDK-independent LLM boundary. */
export class LLMError extends Error {
  readonly recoverable: boolean;
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly provider: LlmProvider | undefined;
  readonly requestId: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(message: string, options: LLMErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.recoverable = options.recoverable ?? false;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
    this.provider = options.provider;
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export class RateLimitError extends LLMError {}
export class AuthError extends LLMError {}
export class ProtocolError extends LLMError {}
export class ContextLimitError extends LLMError {}

/** Recoverable failure raised when a provider stream stops producing events. */
export class StreamIdleTimeoutError extends LLMError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, provider: LlmProvider, retryable = true) {
    super(`LLM stream idle timeout after ${timeoutMs}ms`, {
      recoverable: true,
      retryable,
      provider,
    });
    this.timeoutMs = timeoutMs;
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function errorRecord(error: unknown): Readonly<Record<string, unknown>> {
  return typeof error === 'object' && error !== null
    ? (error as Readonly<Record<string, unknown>>)
    : {};
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value ? value : undefined;
}

function retryAfter(record: Readonly<Record<string, unknown>>): number | undefined {
  const headers = errorRecord(record.headers);
  const raw = stringField(headers, 'retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/** Maps an SDK/provider error to a stable, redacted domain error. */
export function mapSdkError(error: unknown, provider: LlmProvider): LLMError {
  if (error instanceof LLMError) return error;
  const record = errorRecord(error);
  const status = typeof record.status === 'number' ? record.status : undefined;
  const requestId = stringField(record, 'request_id') ?? stringField(record, 'requestId');
  const options = { status, provider, requestId, cause: error };
  if (status === 401 || status === 403) {
    return new AuthError(`Authentication failed for provider ${provider}`, options);
  }
  if (status === 429) {
    return new RateLimitError(`Rate limited by provider ${provider}`, {
      ...options,
      recoverable: true,
      retryable: true,
      retryAfterMs: retryAfter(record),
    });
  }
  const message = stringField(record, 'message')?.toLowerCase() ?? '';
  if (status === 400 && /context|token.*limit|too many tokens/.test(message)) {
    return new ContextLimitError(
      `Context limit exceeded for provider ${provider}; shorten the input or start a new session`,
      {
        ...options,
        recoverable: true,
      },
    );
  }
  const retryable = status === undefined || status >= 500;
  return new LLMError(`LLM request failed for provider ${provider}`, {
    ...options,
    recoverable: retryable,
    retryable,
  });
}
