import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeAlert,
  AlertAlreadyResolvedError,
  AlertNotFoundError,
  alerts,
  evaluateGoals,
  goals,
  resolveAlert,
} from '@dmad/core';
import {
  createTestDb,
  insertMetric,
  seedKpiFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

function addGoal(
  db: TestDb['db'],
  workspaceId: string,
  input: {
    channel?: string | null;
    kpiKey: string;
    operator: 'lte' | 'gte';
    targetValue: number;
    period?: string;
  },
): string {
  const id = `goal_${Math.random().toString(36).slice(2, 10)}`;
  db.insert(goals)
    .values({
      id,
      workspaceId,
      channel: input.channel ?? null,
      kpiKey: input.kpiKey,
      operator: input.operator,
      targetValue: input.targetValue,
      period: input.period ?? 'monthly',
      active: 1,
    })
    .run();
  return id;
}

function alertCount(db: TestDb['db']): number {
  return db.select().from(alerts).all().length;
}

describe('Goals engine — evaluation', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('creates one alert on breach and never duplicates on re-run', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    // Fixture CPL is 2500 cents; the goal allows at most 2000.
    addGoal(tdb.db, ws.id, { kpiKey: 'cpl', operator: 'lte', targetValue: 2000 });

    const first = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(first.evaluated).toBe(1);
    expect(first.created).toHaveLength(1);
    expect(first.duplicatesSkipped).toHaveLength(0);
    expect(first.created[0]?.type).toBe('goal_breach');
    expect(first.created[0]?.kpi_key).toBe('cpl');
    expect(first.created[0]?.observed_value).toBe(2500);
    expect(first.created[0]?.expected_value).toBe(2000);
    expect(first.created[0]?.severity).toBe('warning');
    expect(first.created[0]?.status).toBe('open');

    const second = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(second.created).toHaveLength(0);
    expect(second.duplicatesSkipped).toHaveLength(1);
    expect(alertCount(tdb.db)).toBe(1);
  });

  it('creates a fresh alert after the previous one is resolved', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    addGoal(tdb.db, ws.id, { kpiKey: 'cpl', operator: 'lte', targetValue: 2000 });

    const first = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    const alertId = first.created[0]?.id as string;
    resolveAlert(tdb.db, alertId, 'user_owner');
    const second = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(second.created).toHaveLength(1);
    expect(alertCount(tdb.db)).toBe(2);
  });

  it('marks severe breaches critical (ratio >= 1.5)', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    addGoal(tdb.db, ws.id, { kpiKey: 'cpl', operator: 'lte', targetValue: 1000 });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.created[0]?.severity).toBe('critical');
  });

  it('supports gte goals and stays silent when the goal holds', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    // Fixture leads = 40; goal needs at least 50 → breach.
    addGoal(tdb.db, ws.id, { kpiKey: 'leads', operator: 'gte', targetValue: 50 });
    // Fixture ROAS = 4.0; goal needs at least 3 → holds.
    addGoal(tdb.db, ws.id, { kpiKey: 'roas', operator: 'gte', targetValue: 3 });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.evaluated).toBe(2);
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.kpi_key).toBe('leads');
  });

  it('skips goals with no usable KPI value (insufficient data, never a guess)', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0 });
    addGoal(tdb.db, ws.id, { kpiKey: 'cpl', operator: 'lte', targetValue: 2000 });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.evaluated).toBe(1);
    expect(result.created).toHaveLength(0);
    expect(result.skipped).toHaveLength(1);
    expect(alertCount(tdb.db)).toBe(0);
  });

  it('evaluates channel goals through the channel report', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_ga4', isDemo: 0 });
    const source = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'ga4',
      filename: 'fixture-ga4.csv',
    });
    for (let day = 1; day <= 10; day += 1) {
      const date = `2026-10-${String(day).padStart(2, '0')}`;
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: source.sourceId,
        batchId: source.batchId,
        channel: 'ga4',
        metricDate: date,
        metricName: 'ga4_key_events',
        metricValue: 10,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: source.sourceId,
        batchId: source.batchId,
        channel: 'ga4',
        metricDate: date,
        metricName: 'sessions',
        metricValue: 100,
        unit: 'count',
        metricClass: 'diagnostic',
        isDemo: 0,
      });
    }
    // 100 key events; the goal needs at least 500 → breach.
    addGoal(tdb.db, ws.id, {
      channel: 'ga4',
      kpiKey: 'ga4_key_events',
      operator: 'gte',
      targetValue: 500,
    });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.channel).toBe('ga4');
    expect(result.created[0]?.observed_value).toBe(100);
  });

  it('resolves diagnostic-only keys (email open rate) via diagnostics', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_email', isDemo: 0 });
    const source = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'email',
      filename: 'fixture-email.csv',
    });
    for (let day = 1; day <= 10; day += 1) {
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: source.sourceId,
        batchId: source.batchId,
        channel: 'email',
        metricDate: `2026-10-${String(day).padStart(2, '0')}`,
        metricName: 'email_open_rate',
        metricValue: 0.34,
        unit: 'ratio',
        metricClass: 'diagnostic',
        isDemo: 0,
      });
    }
    // Open rate 0.34; the goal allows at most 0.20 → breach.
    addGoal(tdb.db, ws.id, {
      channel: 'email',
      kpiKey: 'email_open_rate',
      operator: 'lte',
      targetValue: 0.2,
    });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.kpi_key).toBe('email_open_rate');
    expect(result.created[0]?.observed_value).toBeCloseTo(0.34, 10);
  });

  it('ignores inactive goals and invalid goal rows', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const inactiveId = addGoal(tdb.db, ws.id, {
      kpiKey: 'cpl',
      operator: 'lte',
      targetValue: 2000,
    });
    // Raw SQL: tests cannot import drizzle-orm directly (pnpm isolation).
    tdb.db.$client
      .prepare('UPDATE goals SET active = 0 WHERE id = ?')
      .run(inactiveId);
    addGoal(tdb.db, ws.id, {
      kpiKey: 'not_a_kpi',
      operator: 'lte',
      targetValue: 1,
    });
    const result = await evaluateGoals(tdb.db, ws.id, RANGE, {
      webhookEmitter: () => undefined,
    });
    expect(result.evaluated).toBe(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.created).toHaveLength(0);
  });
});

describe('Goals engine — alert lifecycle', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function seedOneAlert(): string {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    addGoal(tdb.db, ws.id, { kpiKey: 'cpl', operator: 'lte', targetValue: 2000 });
    return ws.id;
  }

  it('acknowledges an open alert and is idempotent', async () => {
    const wsId = seedOneAlert();
    const first = await evaluateGoals(tdb.db, wsId, RANGE, {
      webhookEmitter: () => undefined,
    });
    const alertId = first.created[0]?.id as string;
    const acked = acknowledgeAlert(tdb.db, alertId, 'user_owner');
    expect(acked.status).toBe('acknowledged');
    const again = acknowledgeAlert(tdb.db, alertId, 'user_owner');
    expect(again.status).toBe('acknowledged');
  });

  it('throws when acknowledging a resolved alert', async () => {
    const wsId = seedOneAlert();
    const first = await evaluateGoals(tdb.db, wsId, RANGE, {
      webhookEmitter: () => undefined,
    });
    const alertId = first.created[0]?.id as string;
    resolveAlert(tdb.db, alertId, 'user_owner');
    expect(() => acknowledgeAlert(tdb.db, alertId, 'user_owner')).toThrow(
      AlertAlreadyResolvedError,
    );
  });

  it('throws AlertNotFoundError for unknown ids', () => {
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    expect(() => acknowledgeAlert(tdb.db, 'nope', 'user_owner')).toThrow(
      AlertNotFoundError,
    );
    expect(() => resolveAlert(tdb.db, 'nope', 'user_owner')).toThrow(
      AlertNotFoundError,
    );
  });
});
