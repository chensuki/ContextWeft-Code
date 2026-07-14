import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/lib/logger.js';
import { buildAnthropicClientOptions, createLlmClient } from '../../src/llm/factory.js';
import { resolveProviderProfile } from '../../src/llm/providers.js';
import type { LlmConfig, LlmProvider } from '../../src/llm/types.js';

const silentLogger = createLogger({ write: () => undefined });

function config(provider: LlmProvider, apiKey = 'test-key-123'): LlmConfig {
  return Object.freeze({
    provider,
    model: 'fixture-model',
    apiKey,
    baseUrl: 'https://fixture.example/api',
    maxOutputTokens: 4096,
  });
}

describe('buildAnthropicClientOptions', () => {
  it('maps api-key providers to apiKey with authToken explicitly null', () => {
    for (const provider of ['anthropic', 'deepseek', 'minimax'] as const) {
      const options = buildAnthropicClientOptions(
        config(provider),
        resolveProviderProfile(provider),
        silentLogger,
      );
      expect(options.apiKey).toBe('test-key-123');
      expect(options.authToken).toBeNull();
      expect(options.baseURL).toBe('https://fixture.example/api');
      expect(options.maxRetries).toBe(0);
    }
  });

  it('maps the auth-token provider (glm) to authToken with apiKey explicitly null', () => {
    const options = buildAnthropicClientOptions(
      config('glm'),
      resolveProviderProfile('glm'),
      silentLogger,
    );
    expect(options.authToken).toBe('test-key-123');
    expect(options.apiKey).toBeNull();
  });

  it('disables SDK retries (maxRetries: 0) so the project owns retry policy', () => {
    for (const provider of ['anthropic', 'glm', 'deepseek', 'minimax'] as const) {
      const options = buildAnthropicClientOptions(
        config(provider),
        resolveProviderProfile(provider),
        silentLogger,
      );
      expect(options.maxRetries).toBe(0);
    }
  });

  it('injects the project logger so SDK output goes through redaction', () => {
    const options = buildAnthropicClientOptions(
      config('anthropic'),
      resolveProviderProfile('anthropic'),
      silentLogger,
    );
    expect(options.logger).toBeDefined();
    expect(typeof options.logger?.info).toBe('function');
  });

  it('passes the resolved baseURL verbatim for every provider', () => {
    for (const provider of ['anthropic', 'glm', 'deepseek', 'minimax'] as const) {
      const cfg = config(provider);
      const options = buildAnthropicClientOptions(cfg, resolveProviderProfile(provider), silentLogger);
      expect(options.baseURL).toBe(cfg.baseUrl);
    }
  });
});

describe('createLlmClient', () => {
  it('returns an LlmClient exposing the SDK-independent stream interface', () => {
    const client = createLlmClient(config('anthropic'), silentLogger);
    expect(typeof client.stream).toBe('function');
  });

  it('the explicit null fields neutralize ambient SDK credentials', () => {
    // Structural guarantee: regardless of the active provider, the opposite
    // credential slot is always null so an ambient ANTHROPIC_API_KEY /
    // ANTHROPIC_AUTH_TOKEN cannot be silently picked up by the SDK.
    for (const provider of ['anthropic', 'glm', 'deepseek', 'minimax'] as const) {
      const profile = resolveProviderProfile(provider);
      const options = buildAnthropicClientOptions(config(provider), profile, silentLogger);
      if (profile.authMode === 'api-key') {
        expect(options.apiKey).not.toBeNull();
        expect(options.authToken).toBeNull();
      } else {
        expect(options.authToken).not.toBeNull();
        expect(options.apiKey).toBeNull();
      }
    }
  });
});
