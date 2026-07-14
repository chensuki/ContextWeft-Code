import { pathToFileURL } from 'node:url';
import { createM1Runtime } from '../../src/bootstrap.js';
import { runAgentTurn } from '../../src/core/agent-loop/loop.js';
import { ToolRegistryBuilder } from '../../src/core/tool-registry/index.js';
import type { LlmClient } from '../../src/llm/types.js';

const WARMUP_RUNS = 5;
const SAMPLE_RUNS = 30;

export interface Measurement {
  readonly name: string;
  readonly p95Ms: number;
  readonly samples: readonly number[];
}

export interface MemoryMeasurement {
  readonly p95Mb: number;
  readonly samples: readonly number[];
}

/** Calculates a percentile using the acceptance checklist's nearest-rank method. */
export function nearestRankPercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) throw new Error('At least one sample is required');
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(percentile * sorted.length));
  return sorted[rank - 1] ?? sorted[sorted.length - 1] ?? 0;
}

/** Warms a scenario five times, then records thirty wall-clock samples. */
export async function measureScenario(
  name: string,
  operation: () => Promise<void>,
): Promise<Measurement> {
  for (let index = 0; index < WARMUP_RUNS; index += 1) await operation();
  const samples: number[] = [];
  for (let index = 0; index < SAMPLE_RUNS; index += 1) {
    const started = performance.now();
    await operation();
    samples.push(performance.now() - started);
  }
  return { name, p95Ms: nearestRankPercentile(samples, 0.95), samples };
}

function textClient(): LlmClient {
  return {
    async *stream() {
      yield { type: 'text_delta', text: 'ok' } as const;
      yield { type: 'content_block_stop', index: 0 } as const;
      yield { type: 'message_stop', stopReason: 'end_turn' } as const;
    },
  };
}

async function localLoop(): Promise<void> {
  const registry = new ToolRegistryBuilder({
    checkPermission: () => ({ allowed: true }),
  }).build();
  const result = await runAgentTurn({
    llmClient: textClient(),
    toolRegistry: registry,
    systemPrompt: 'performance fixture',
    messages: [],
    userMessage: 'hello',
    cwd: process.cwd(),
    abortSignal: new AbortController().signal,
  });
  if (result.status !== 'completed') throw new Error('Local mock loop did not complete');
}

async function assembleRuntime(): Promise<void> {
  createM1Runtime({
    LLM_PROVIDER: 'anthropic',
    LLM_MODEL: 'performance-fixture',
    LLM_API_KEY: 'performance-fixture',
  });
}

async function measureMemory(): Promise<MemoryMeasurement> {
  for (let index = 0; index < WARMUP_RUNS; index += 1) await localLoop();
  const samples: number[] = [];
  for (let index = 0; index < SAMPLE_RUNS; index += 1) {
    await localLoop();
    samples.push(process.memoryUsage().rss / 1024 / 1024);
  }
  return { p95Mb: nearestRankPercentile(samples, 0.95), samples };
}

async function firstRealToken(): Promise<void> {
  const runtime = createM1Runtime();
  const stream = runtime.llmClient.stream({
    systemPrompt: runtime.systemPrompt,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    tools: [],
    maxOutputTokens: runtime.config.maxOutputTokens,
    abortSignal: new AbortController().signal,
  });
  for await (const event of stream) {
    if (event.type === 'text_delta') return;
  }
  throw new Error('Provider returned no text token');
}

async function buildReport(includeRealApi: boolean): Promise<Readonly<Record<string, unknown>>> {
  const runtimeAssembly = await measureScenario('runtimeAssembly', assembleRuntime);
  const localMockLoop = await measureScenario('localMockLoop', localLoop);
  const memoryRss = await measureMemory();
  if (!includeRealApi) {
    return {
      runtimeAssembly,
      localMockLoop,
      memoryRss,
      realApiFirstToken: 'not requested',
      note: 'Interactive TUI cold start requires a real TTY and is measured manually.',
    };
  }
  const realApiFirstToken = await measureScenario('realApiFirstToken', firstRealToken);
  return { runtimeAssembly, localMockLoop, memoryRss, realApiFirstToken };
}

async function main(): Promise<void> {
  try {
    const report = await buildReport(process.argv.includes('--real-api'));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invokedPath) void main();
