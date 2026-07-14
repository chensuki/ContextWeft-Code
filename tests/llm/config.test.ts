import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_OUTPUT_TOKENS, loadLlmConfig } from '../../src/llm/config.js';
import { PROVIDER_PROFILES, resolveProviderProfile } from '../../src/llm/providers.js';

describe('provider profiles', () => {
  it('registers the four Anthropic-compatible providers', () => {
    expect(PROVIDER_PROFILES).toEqual({
      anthropic: {
        id: 'anthropic',
        defaultBaseUrl: 'https://api.anthropic.com',
        authMode: 'api-key',
      },
      glm: {
        id: 'glm',
        defaultBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
        authMode: 'auth-token',
      },
      deepseek: {
        id: 'deepseek',
        defaultBaseUrl: 'https://api.deepseek.com/anthropic',
        authMode: 'api-key',
      },
      minimax: {
        id: 'minimax',
        defaultBaseUrl: 'https://api.minimaxi.com/anthropic',
        authMode: 'api-key',
      },
    });
  });

  it('rejects an unknown provider', () => {
    expect(() => resolveProviderProfile('unknown')).toThrow(/unknown provider/i);
  });
});

describe('loadLlmConfig', () => {
  it('loads a normalized immutable config using the provider default URL', () => {
    const config = loadLlmConfig({
      LLM_PROVIDER: ' glm ',
      LLM_MODEL: ' glm-model ',
      LLM_API_KEY: ' secret ',
    });

    expect(config).toEqual({
      provider: 'glm',
      model: 'glm-model',
      apiKey: 'secret',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it.each([
    'LLM_PROVIDER',
    'LLM_MODEL',
    'LLM_API_KEY',
  ] as const)('fails before networking when %s is empty', (missing) => {
    const env = {
      LLM_PROVIDER: 'anthropic',
      LLM_MODEL: 'model',
      LLM_API_KEY: 'secret',
      [missing]: '   ',
    };

    expect(() => loadLlmConfig(env)).toThrow(new RegExp(missing));
  });

  it('allows HTTP only for loopback base URLs', () => {
    expect(() =>
      loadLlmConfig({
        LLM_PROVIDER: 'anthropic',
        LLM_MODEL: 'model',
        LLM_API_KEY: 'secret',
        LLM_BASE_URL: 'http://example.com',
      }),
    ).toThrow(/https/i);

    expect(
      loadLlmConfig({
        LLM_PROVIDER: 'anthropic',
        LLM_MODEL: 'model',
        LLM_API_KEY: 'secret',
        LLM_BASE_URL: 'http://127.0.0.1:8080/anthropic',
      }).baseUrl,
    ).toBe('http://127.0.0.1:8080/anthropic');
  });

  it('does not fall back to provider-specific environment variables', () => {
    expect(() =>
      loadLlmConfig({
        LLM_PROVIDER: 'anthropic',
        LLM_MODEL: '',
        LLM_API_KEY: '',
        CLAUDE_MODEL: 'ambient-model',
        ANTHROPIC_API_KEY: 'ambient-secret',
      }),
    ).toThrow(/LLM_MODEL/);
  });
});
