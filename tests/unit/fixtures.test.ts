import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDb,
  seedAnomalyFixture,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

describe('fixtures (known ground truth for P3/P4)', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function sumMetric(workspaceId: string, metricName: string): number {
    const scoped = tdb.db.$client
      .prepare(
        'SELECT COALESCE(SUM(metric_value), 0) AS total FROM daily_metrics WHERE workspace_id = ? AND metric_name = ?',
      )
      .get(workspaceId, metricName) as { total: number };
    return scoped.total;
  }

  function allMetricRows(workspaceId: string) {
    return tdb.db.$client
      .prepare('SELECT is_demo FROM daily_metrics WHERE workspace_id = ?')
      .all(workspaceId) as { is_demo: number }[];
  }

  it('KPI fixture sums to the documented totals', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const totals = seedKpiFixture(tdb.db, ws.id, 0);
    expect(totals).toEqual({
      sourceId: totals.sourceId,
      batchId: totals.batchId,
      spendCents: 100000,
      leads: 40,
      customers: 10,
      revenueCents: 400000,
    });
    expect(sumMetric(ws.id, 'spend_cents')).toBe(100000);
    expect(sumMetric(ws.id, 'leads')).toBe(40);
    expect(sumMetric(ws.id, 'new_customers')).toBe(10);
    expect(sumMetric(ws.id, 'revenue_cents')).toBe(400000);
    const rows = allMetricRows(ws.id);
    expect(rows).toHaveLength(40);
    expect(rows.every((row) => row.is_demo === 0)).toBe(true);
  });

  it('anomaly fixture has a flat baseline and one spike day', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const fixture = seedAnomalyFixture(tdb.db, ws.id, 0);
    expect(fixture.baselineDays).toBe(28);
    expect(fixture.spikeDate).toBe('2026-10-29');
    expect(fixture.baselineCplCents).toBe(2000);
    expect(fixture.spikeCplCents).toBe(4500);
    expect(sumMetric(ws.id, 'spend_cents')).toBe(28 * 2000 + 4500);
    expect(sumMetric(ws.id, 'leads')).toBe(29);
    const spike = tdb.db.$client
      .prepare(
        'SELECT metric_value FROM daily_metrics WHERE workspace_id = ? AND metric_name = ? AND metric_date = ?',
      )
      .get(ws.id, 'spend_cents', '2026-10-29') as { metric_value: number };
    expect(spike.metric_value).toBe(4500);
  });

  it('demo fixture rows carry is_demo=1', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
    seedKpiFixture(tdb.db, ws.id, 1);
    const rows = allMetricRows(ws.id);
    expect(rows).toHaveLength(40);
    expect(rows.every((row) => row.is_demo === 1)).toBe(true);
  });
});
