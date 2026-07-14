import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { buildAnthropicClientOptions } from '../../src/llm/factory.js';
import { resolveProviderProfile } from '../../src/llm/providers.js';
import type { LlmConfig } from '../../src/llm/types.js';

function config(provider: LlmConfig['provider']): LlmConfig {
  return {
    provider,
    model: 'model',
    apiKey: 'secret',
    baseUrl: 'https://example.com/anthropic',
    maxOutputTokens: 4096,
  };
}

describe('buildAnthropicClientOptions', () => {
  it('uses API key auth while explicitly disabling token fallback', () => {
    const options = buildAnthropicClientOptions(
      config('deepseek'),
      resolveProviderProfile('deepseek'),
      createLogger({ write: () => undefined }),
    );

    expect(options).toMatchObject({
      apiKey: 'secret',
      authToken: null,
      baseURL: 'https://example.com/anthropic',
      maxRetries: 0,
    });
  });

  it('uses auth token for GLM while explicitly disabling API key fallback', () => {
    const options = buildAnthropicClientOptions(
      config('glm'),
      resolveProviderProfile('glm'),
      createLogger({ write: () => undefined }),
    );

    expect(options).toMatchObject({
      apiKey: null,
      authToken: 'secret',
      maxRetries: 0,
    });
  });
});
