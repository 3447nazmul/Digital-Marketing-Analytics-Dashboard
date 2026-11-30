import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeSpendPacing,
  getSpendPacing,
  PacingBudgetMissingError,
} from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

describe('spend pacing', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('reports spent, remaining, and ratio for a month with a budget', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 200000,
    });
    seedKpiFixture(tdb.db, ws.id, 0);
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-10');
    expect(pacing.workspace_id).toBe(ws.id);
    expect(pacing.data_mode).toBe('real');
    expect(pacing.period_start).toBe('2026-10-01');
    expect(pacing.period_end).toBe('2026-10-31');
    expect(pacing.budget_cents).toBe(200000);
    expect(pacing.spent_cents).toBe(100000);
    expect(pacing.remaining_cents).toBe(100000);
    expect(pacing.pacing_ratio).toBe(0.5);
  });

  it('tags demo workspaces as demo', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_demo',
      isDemo: 1,
      monthlyBudgetCents: 200000,
    });
    seedKpiFixture(tdb.db, ws.id, 1);
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-10');
    expect(pacing.data_mode).toBe('demo');
    expect(pacing.spent_cents).toBe(100000);
  });

  it('throws PacingBudgetMissingError when no budget is configured', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    expect(() => getSpendPacing(tdb.db, ws.id, '2026-10')).toThrow(
      PacingBudgetMissingError,
    );
    expect(
      computeSpendPacing(tdb.db, ws.id, '2026-10-01', '2026-10-31'),
    ).toBeNull();
  });

  it('reports over-budget months with a ratio above 1 and negative remaining', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 50000,
    });
    seedKpiFixture(tdb.db, ws.id, 0);
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-10');
    expect(pacing.spent_cents).toBe(100000);
    expect(pacing.remaining_cents).toBe(-50000);
    expect(pacing.pacing_ratio).toBe(2);
  });

  it('reports a null ratio for a zero budget instead of dividing by zero', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 0,
    });
    seedKpiFixture(tdb.db, ws.id, 0);
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-10');
    expect(pacing.pacing_ratio).toBeNull();
    expect(pacing.remaining_cents).toBe(-100000);
  });

  it('reports zero spend for a month with no spend rows', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 200000,
    });
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-10');
    expect(pacing.spent_cents).toBe(0);
    expect(pacing.remaining_cents).toBe(200000);
    expect(pacing.pacing_ratio).toBe(0);
  });

  it('rejects malformed month strings', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 200000,
    });
    expect(() => getSpendPacing(tdb.db, ws.id, '2026-13')).toThrow();
    expect(() => getSpendPacing(tdb.db, ws.id, '2026-1')).toThrow();
    expect(() => getSpendPacing(tdb.db, ws.id, 'Oct 2026')).toThrow();
  });

  it('handles February month-end correctly', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 100000,
    });
    const pacing = getSpendPacing(tdb.db, ws.id, '2026-02');
    expect(pacing.period_start).toBe('2026-02-01');
    expect(pacing.period_end).toBe('2026-02-28');
  });
});
