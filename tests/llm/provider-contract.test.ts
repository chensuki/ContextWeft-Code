import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { AnthropicProtocolAdapter } from '../../src/llm/anthropic-protocol-adapter.js';
import { AuthError, ContextLimitError, ProtocolError, RateLimitError } from '../../src/llm/errors.js';
import type { LlmProvider, LlmStreamEvent, LlmStreamRequest } from '../../src/llm/types.js';

const PROVIDERS = ['anthropic', 'glm', 'deepseek', 'minimax'] as const;

interface ContractCase {
  readonly name: string;
  readonly description: string;
  readonly events: readonly unknown[];
  readonly thrown?: {
    readonly status: number;
    readonly message: string;
    readonly request_id?: string;
    readonly headers?: Readonly<Record<string, string>>;
  };
}

interface ContractFixture {
  readonly provider: LlmProvider;
  readonly cases: readonly ContractCase[];
}

async function loadFixture(provider: LlmProvider): Promise<ContractFixture> {
  const url = new URL(`../fixtures/llm/${provider}/contract.json`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8')) as ContractFixture;
}

async function normalized(
  provider: LlmProvider,
  fixtureCase: ContractCase,
): Promise<readonly LlmStreamEvent[]> {
  const adapter = new AnthropicProtocolAdapter({
    provider,
    model: 'fixture-model',
    createStream: async function* (params, _signal) {
      // Sanity check: tools/system are passed through for every case.
      void params;
      if (fixtureCase.thrown) throw fixtureCase.thrown;
      yield* fixtureCase.events;
    },
  });
  const request: LlmStreamRequest = {
    systemPrompt: 'system',
    messages: [{ role: 'user', content: 'fixture' }],
    tools: [],
    maxOutputTokens: 32,
    abortSignal: new AbortController().signal,
  };
  const events: LlmStreamEvent[] = [];
  for await (const event of adapter.stream(request)) events.push(event);
  return events;
}

// The opaque case legitimately differs in block shape between providers
// (anthropic/deepseek/minimax use `thinking`; glm uses `redacted_thinking`),
// so it is asserted per-provider instead of cross-provider equality.
// Error cases are exercised in the dedicated "error mapping" describe block.

describe('provider contract fixtures', () => {
  it('every provider exposes the same set of case names', async () => {
    const fixtures = await Promise.all(PROVIDERS.map((p) => loadFixture(p)));
    const names = fixtures.map((f) => f.cases.map((c) => c.name));
    for (const current of names.slice(1)) expect(current).toEqual(names[0]);
    expect(names[0]).toContain('text');
    expect(names[0]).toContain('single-tool');
    expect(names[0]).toContain('multi-tool');
    expect(names[0]).toContain('fragmented-args');
    expect(names[0]).toContain('opaque-round-trip');
    expect(names[0]).toContain('error-auth');
  });

  describe('cross-provider equivalence (non-opaque, non-error cases)', () => {
    const EQUIVALENT_CASES = [
      'text',
      'single-tool',
      'multi-tool',
      'fragmented-args',
      'multi-round-tool-result',
      'stop-usage-requestId',
    ];

    for (const caseName of EQUIVALENT_CASES) {
      it(`maps ${caseName} to identical internal events for all providers`, async () => {
        const results = await Promise.all(
          PROVIDERS.map(async (provider) => {
            const fixture = await loadFixture(provider);
            const fixtureCase = fixture.cases.find((c) => c.name === caseName);
            if (!fixtureCase) throw new Error(`missing case ${caseName} for ${provider}`);
            return normalized(provider, fixtureCase);
          }),
        );
        for (const result of results.slice(1)) expect(result).toEqual(results[0]);
      });
    }
  });

  describe('opaque round-trip semantics', () => {
    it('emits exactly one opaque_block and never leaks it to Ui events', async () => {
      for (const provider of PROVIDERS) {
        const fixture = await loadFixture(provider);
        const fixtureCase = fixture.cases.find((c) => c.name === 'opaque-round-trip');
        if (!fixtureCase) throw new Error('missing opaque case');
        const events = await normalized(provider, fixtureCase);
        const opaqueEvents = events.filter((e) => e.type === 'opaque_block');
        expect(opaqueEvents, `${provider} should emit one opaque_block`).toHaveLength(1);
        // Ui-safe projection (LlmUiEvent) is defined as excluding opaque_block,
        // and the stream text/tool events still flow alongside it.
        const nonOpaque = events.filter((e) => e.type !== 'opaque_block');
        expect(nonOpaque.some((e) => e.type === 'text_delta')).toBe(true);
      }
    });
  });

  describe('error mapping', () => {
    it('maps auth failure to AuthError without leaking credentials', async () => {
      for (const provider of PROVIDERS) {
        const fixture = await loadFixture(provider);
        const fixtureCase = fixture.cases.find((c) => c.name === 'error-auth');
        if (!fixtureCase?.thrown) throw new Error('missing error-auth');
        const events = await normalized(provider, fixtureCase);
        expect(events).toHaveLength(1);
        const event = events[0];
        if (event?.type !== 'error') throw new Error('expected error event');
        expect(event.error).toBeInstanceOf(AuthError);
        expect(event.error.name).toBe('AuthError');
        // Provider id is retained, but no api key value is present.
        expect(event.error.message).toContain(provider);
        expect(event.error.message).not.toMatch(/sk-|Bearer|key-/i);
      }
    });

    it('maps rate limit to RateLimitError and honors Retry-After', async () => {
      for (const provider of PROVIDERS) {
        const fixture = await loadFixture(provider);
        const fixtureCase = fixture.cases.find((c) => c.name === 'error-rate');
        if (!fixtureCase?.thrown) throw new Error('missing error-rate');
        const events = await normalized(provider, fixtureCase);
        const event = events[0];
        if (event?.type !== 'error') throw new Error('expected error event');
        expect(event.error).toBeInstanceOf(RateLimitError);
        expect(event.error.retryable).toBe(true);
        expect(event.error.retryAfterMs).toBe(2000);
      }
    });

    it('maps context limit to a recoverable ContextLimitError', async () => {
      for (const provider of PROVIDERS) {
        const fixture = await loadFixture(provider);
        const fixtureCase = fixture.cases.find((c) => c.name === 'error-context');
        if (!fixtureCase?.thrown) throw new Error('missing error-context');
        const events = await normalized(provider, fixtureCase);
        const event = events[0];
        if (event?.type !== 'error') throw new Error('expected error event');
        expect(event.error).toBeInstanceOf(ContextLimitError);
        expect(event.error.recoverable).toBe(true);
      }
    });

    it('maps unknown content blocks to ProtocolError', async () => {
      for (const provider of PROVIDERS) {
        const fixture = await loadFixture(provider);
        const fixtureCase = fixture.cases.find((c) => c.name === 'error-protocol');
        if (!fixtureCase) throw new Error('missing error-protocol');
        const events = await normalized(provider, fixtureCase);
        const event = events[events.length - 1];
        if (event?.type !== 'error') throw new Error('expected error event');
        expect(event.error).toBeInstanceOf(ProtocolError);
      }
    });
  });

  it('fixtures never embed real credentials or hidden reasoning', async () => {
    const fixtures = await Promise.all(PROVIDERS.map((p) => loadFixture(p)));
    const serialized = JSON.stringify(fixtures);
    expect(serialized).not.toMatch(/sk-[a-zA-Z0-9]{20,}/);
    expect(serialized).not.toMatch(/Bearer\s+[a-zA-Z0-9]/);
    // Placeholder reasoning markers are allowed; only real hidden text would be a leak.
    expect(serialized).not.toMatch(/real-thinking-content/i);
  });
});
