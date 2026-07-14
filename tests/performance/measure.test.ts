import { describe, expect, it } from 'vitest';
import { measureScenario, nearestRankPercentile } from './measure.js';

describe('performance measurement', () => {
  it('uses nearest-rank P95', () => {
    expect(nearestRankPercentile([30, 10, 20, 40, 50], 0.95)).toBe(50);
    expect(
      nearestRankPercentile(
        Array.from({ length: 30 }, (_, index) => index + 1),
        0.95,
      ),
    ).toBe(29);
  });

  it('warms up five times and records thirty samples by default', async () => {
    let calls = 0;
    const result = await measureScenario('fixture', async () => {
      calls += 1;
    });

    expect(calls).toBe(35);
    expect(result.name).toBe('fixture');
    expect(result.samples).toHaveLength(30);
    expect(result.p95Ms).toBeGreaterThanOrEqual(0);
  });
});
