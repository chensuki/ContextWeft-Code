import { DEFAULT_MAX_OUTPUT_TOKENS } from './constants.js';
import { ConfigError } from './errors.js';
import { resolveProviderProfile } from './providers.js';
import type { LlmConfig } from './types.js';

export { DEFAULT_MAX_OUTPUT_TOKENS } from './constants.js';

function requiredValue(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new ConfigError(`${name} must be a non-empty value`);
  }
  return value;
}

function validateBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('LLM_BASE_URL must be an absolute HTTP(S) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('LLM_BASE_URL must be an absolute HTTP(S) URL');
  }
  const loopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol === 'http:' && !loopback) {
    throw new ConfigError('LLM_BASE_URL must use HTTPS unless it targets a loopback address');
  }
  return value;
}

/** Loads the single active provider configuration from generic environment variables. */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const providerValue = requiredValue(env, 'LLM_PROVIDER').toLowerCase();
  const profile = resolveProviderProfile(providerValue);
  const model = requiredValue(env, 'LLM_MODEL');
  const apiKey = requiredValue(env, 'LLM_API_KEY');
  const override = env.LLM_BASE_URL?.trim();
  const baseUrl = validateBaseUrl(override || profile.defaultBaseUrl);

  return Object.freeze({
    provider: profile.id,
    model,
    apiKey,
    baseUrl,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  });
}
