import { ConfigError } from './errors.js';
import type { LlmProvider, ProviderProfile } from './types.js';

export const PROVIDER_PROFILES = Object.freeze({
  anthropic: Object.freeze({
    id: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    authMode: 'api-key',
  }),
  glm: Object.freeze({
    id: 'glm',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    authMode: 'auth-token',
  }),
  deepseek: Object.freeze({
    id: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com/anthropic',
    authMode: 'api-key',
  }),
  minimax: Object.freeze({
    id: 'minimax',
    defaultBaseUrl: 'https://api.minimaxi.com/anthropic',
    authMode: 'api-key',
  }),
} satisfies Readonly<Record<LlmProvider, ProviderProfile>>);

/** Resolves a provider profile without accepting aliases or implicit defaults. */
export function resolveProviderProfile(value: string): ProviderProfile {
  if (value in PROVIDER_PROFILES) {
    return PROVIDER_PROFILES[value as LlmProvider];
  }
  throw new ConfigError(`Unknown provider in LLM_PROVIDER: ${value}`);
}
