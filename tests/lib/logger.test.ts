import { describe, expect, it } from 'vitest';
import { createLogger, redactSensitive } from '../../src/lib/logger.js';

describe('redactSensitive', () => {
  it('redacts secret object fields without mutating the input', () => {
    const input = { provider: 'glm', apiKey: 'secret-value', nested: { token: 'token-value' } };

    expect(redactSensitive(input)).toEqual({
      provider: 'glm',
      apiKey: '[REDACTED]',
      nested: { token: '[REDACTED]' },
    });
    expect(input.apiKey).toBe('secret-value');
  });

  it('redacts authorization values and URL credentials in strings', () => {
    const text = 'Authorization: Bearer abc123 https://user:pass@example.com/path';

    expect(redactSensitive(text)).toBe(
      'Authorization: [REDACTED] https://[REDACTED]@example.com/path',
    );
  });

  it('preserves useful Error details while redacting their messages', () => {
    const redacted = redactSensitive(new Error('LLM_API_KEY=real-secret is invalid'));

    expect(redacted).toEqual({
      name: 'Error',
      message: 'LLM_API_KEY=[REDACTED] is invalid',
    });
  });

  it('redacts JSON-style key/value with single quotes', () => {
    expect(redactSensitive("body = {'token':'secret-value'}")).toBe(
      "body = {'token':'[REDACTED]'}",
    );
  });

  it('redacts Cookie header values', () => {
    expect(redactSensitive('Cookie: sessionid=secret-value; path=/')).toBe('Cookie: [REDACTED]');
  });
});

describe('createLogger', () => {
  it('filters lower-priority messages and emits redacted JSON lines', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'warn', write: (line) => lines.push(line) });

    logger.info('hidden');
    logger.error('request failed', { apiKey: 'secret-value', requestId: 'req-1' });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('request failed');
    expect(lines[0]).toContain('req-1');
    expect(lines[0]).not.toContain('secret-value');
  });
});
