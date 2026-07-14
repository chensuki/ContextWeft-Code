import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import type { MessageCreateParamsStreaming } from '@anthropic-ai/sdk/resources/messages/messages';
import type { Logger } from '../lib/logger.js';
import { createLogger } from '../lib/logger.js';
import { AnthropicProtocolAdapter } from './anthropic-protocol-adapter.js';
import { resolveProviderProfile } from './providers.js';
import { type RetryPolicy, withPreStreamRetry } from './retry.js';
import type { LlmClient, LlmConfig, ProviderProfile } from './types.js';

function sdkLogger(logger: Logger): NonNullable<ClientOptions['logger']> {
  return {
    debug: (message, ...rest) => logger.debug(message, rest),
    info: (message, ...rest) => logger.info(message, rest),
    warn: (message, ...rest) => logger.warn(message, rest),
    error: (message, ...rest) => logger.error(message, rest),
  };
}

/** Builds explicit SDK options so ambient Anthropic credentials cannot take precedence. */
export function buildAnthropicClientOptions(
  config: LlmConfig,
  profile: ProviderProfile,
  logger: Logger,
): ClientOptions {
  return {
    baseURL: config.baseUrl,
    apiKey: profile.authMode === 'api-key' ? config.apiKey : null,
    authToken: profile.authMode === 'auth-token' ? config.apiKey : null,
    maxRetries: 0,
    logger: sdkLogger(logger),
  };
}

async function* sdkStream(
  client: Anthropic,
  params: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): AsyncIterable<unknown> {
  const stream = await client.messages.create(params as unknown as MessageCreateParamsStreaming, {
    signal,
  });
  yield* stream;
}

/** Creates the one active, retry-decorated LLM client for the selected provider. */
export function createLlmClient(
  config: LlmConfig,
  logger: Logger = createLogger(),
  retryPolicy: RetryPolicy = {},
): LlmClient {
  const profile = resolveProviderProfile(config.provider);
  const sdk = new Anthropic(buildAnthropicClientOptions(config, profile, logger));
  const adapter = new AnthropicProtocolAdapter({
    provider: config.provider,
    model: config.model,
    createStream: (params, signal) => sdkStream(sdk, params, signal),
  });
  return withPreStreamRetry(adapter, retryPolicy);
}
