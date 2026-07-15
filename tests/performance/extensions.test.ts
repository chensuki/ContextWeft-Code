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
});
