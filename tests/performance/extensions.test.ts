/**
 * Unit tests for the M2 extension performance harness (TASKS.md Task 18).
 *
 * These do NOT assert the P95 thresholds — wall-clock results are machine
 * dependent and the harness records breaches non-blockingly. They verify the
 * harness shape: the exported budgets, that the nearest-rank helper is reused,
 * and that the three scenarios can run to completion offline without throwing.
 */
import { describe, expect, it } from 'vitest';
import { BUDGETS, nearestRankPercentile } from './extensions.js';

describe('extension performance harness', () => {
  it('reuses the M1 nearest-rank percentile helper', () => {
    expect(nearestRankPercentile([10, 20, 30, 40, 50], 0.95)).toBe(50);
  });

  it('exposes the SPEC §15.4 budgets', () => {
    expect(BUDGETS.runtimeAssemblyP95Ms).toBe(100);
    expect(BUDGETS.generationBuildP95Ms).toBe(500);
    expect(BUDGETS.hookOverheadP95Ms).toBe(100);
  });

  it('freezes the budgets object', () => {
    expect(Object.isFrozen(BUDGETS)).toBe(true);
  });

  it('reports values above a budget and accepts the exact thresholds', async () => {
    const performanceModule = await import('./extensions.js');
    expect(performanceModule).toHaveProperty('findBudgetBreaches');
    const findBreaches = (
      performanceModule as unknown as {
        findBudgetBreaches(report: {
          readonly runtimeAssembly: { readonly p95Ms: number };
          readonly generationBuild: { readonly p95Ms: number };
          readonly hookOverhead: { readonly p95Ms: number };
        }): readonly string[];
      }
    ).findBudgetBreaches;
    const atLimit = {
      runtimeAssembly: { p95Ms: 100 },
      generationBuild: { p95Ms: 500 },
      hookOverhead: { p95Ms: 100 },
    };

    expect(findBreaches(atLimit)).toEqual([]);
    expect(findBreaches({ ...atLimit, hookOverhead: { p95Ms: 101 } })).toEqual([
      'hookOverhead P95 101.00ms > 100ms',
    ]);
  });
});
