import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detectAnomalies,
  detectSeriesAnomalies,
} from '@dmad/core';
import {
  createTestDb,
  insertMetric,
  seedAnomalyFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

describe('Anomaly detector — pure series scan', () => {
  function flatSeries(days: number, value: number): { date: string; value: number }[] {
    const points: { date: string; value: number }[] = [];
    for (let i = 0; i < days; i += 1) {
      points.push({
        date: `2026-10-${String(i + 1).padStart(2, '0')}`,
        value,
      });
    }
    return points;
  }

  it('flags nothing on a flat baseline (0 false positives)', () => {
    const findings = detectSeriesAnomalies(flatSeries(29, 2000));
    expect(findings).toHaveLength(0);
  });

  it('flags a spike off a flat baseline with a large z-score', () => {
    const points = [...flatSeries(28, 2000), { date: '2026-10-29', value: 4500 }];
    const findings = detectSeriesAnomalies(points);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.date).toBe('2026-10-29');
    expect(findings[0]?.observedValue).toBe(4500);
    expect(findings[0]?.baselineMedian).toBe(2000);
    expect(Math.abs(findings[0]?.zScore ?? 0)).toBeGreaterThan(2.5);
  });

  it('flags a drop as well as a spike', () => {
    const points = [...flatSeries(28, 2000), { date: '2026-10-29', value: 200 }];
    const findings = detectSeriesAnomalies(points);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.zScore ?? 0).toBeLessThan(-2.5);
  });

  it('needs a minimum baseline before testing a day', () => {
    const points = [...flatSeries(6, 2000), { date: '2026-10-07', value: 9000 }];
    expect(detectSeriesAnomalies(points)).toHaveLength(0);
    const enough = [...flatSeries(7, 2000), { date: '2026-10-08', value: 9000 }];
    expect(detectSeriesAnomalies(enough)).toHaveLength(1);
  });

  it('respects a custom threshold', () => {
    const points = [...flatSeries(28, 2000), { date: '2026-10-29', value: 2100 }];
    // z for +100 off a flat 2000 baseline: 0.6745*100/20 = 3.37.
    expect(detectSeriesAnomalies(points)).toHaveLength(1);
    expect(detectSeriesAnomalies(points, { threshold: 5 })).toHaveLength(0);
  });

  it('uses a rolling baseline: an old spike does not flag later flat days', () => {
    const points = [...flatSeries(28, 2000), { date: '2026-10-29', value: 4500 }];
    for (let i = 1; i <= 28; i += 1) {
      const date = new Date(Date.UTC(2026, 9, 29 + i)).toISOString().slice(0, 10);
      points.push({ date, value: 2000 });
    }
    const findings = detectSeriesAnomalies(points);
    expect(findings.map((finding) => finding.date)).toEqual(['2026-10-29']);
  });
});

describe('Anomaly detector — database scan', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('flags the frozen fixture spike day with z > 2.5 and nothing else', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const report = detectAnomalies(tdb.db, ws.id);

    expect(report.workspace_id).toBe(ws.id);
    expect(report.data_mode).toBe('real');
    // Two findings: the CPL spike and the spend spike behind it (leads
    // stay flat at 1/day, so no leads finding). Both are real.
    expect(report.anomalies).toHaveLength(2);
    const cpl = report.anomalies.filter((a) => a.kpi_key === 'cpl');
    expect(cpl).toHaveLength(1);
    expect(cpl[0]?.date).toBe('2026-10-29');
    expect(cpl[0]?.channel).toBe('meta_ads');
    expect(cpl[0]?.observed_value).toBe(4500);
    expect(cpl[0]?.baseline_median).toBe(2000);
    expect(cpl[0]?.z_score ?? 0).toBeGreaterThan(2.5);
    expect(cpl[0]?.severity).toBe('critical');
    expect(cpl[0]?.plain_explanation).toContain('2026-10-29');
    const spend = report.anomalies.filter(
      (a) => a.kpi_key === 'spend_vs_budget_pacing',
    );
    expect(spend).toHaveLength(1);
    expect(spend[0]?.date).toBe('2026-10-29');
    expect(spend[0]?.observed_value).toBe(4500);
    expect(spend[0]?.baseline_median).toBe(2000);
  });

  it('flags nothing when the window ends before the spike', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const report = detectAnomalies(tdb.db, ws.id, { endDate: '2026-10-28' });
    expect(report.anomalies).toHaveLength(0);
  });

  it('returns an empty report for a workspace with no data', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0 });
    const report = detectAnomalies(tdb.db, ws.id);
    expect(report.anomalies).toHaveLength(0);
  });

  it('flags channel-scoped conversion spikes under their own key', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_ga4', isDemo: 0 });
    const source = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'ga4',
      filename: 'fixture-ga4.csv',
    });
    const writeDay = (date: string, value: number) => {
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: source.sourceId,
        batchId: source.batchId,
        channel: 'ga4',
        metricDate: date,
        metricName: 'ga4_key_events',
        metricValue: value,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
    };
    for (let day = 1; day <= 28; day += 1) {
      writeDay(`2026-10-${String(day).padStart(2, '0')}`, 50);
    }
    writeDay('2026-10-29', 200);
    const report = detectAnomalies(tdb.db, ws.id);
    const conversions = report.anomalies.filter(
      (a) => a.kpi_key === 'ga4_key_events',
    );
    expect(conversions).toHaveLength(1);
    expect(conversions[0]?.channel).toBe('ga4');
    expect(conversions[0]?.observed_value).toBe(200);
    expect(conversions[0]?.baseline_median).toBe(50);
  });

  it('keeps demo and real workspaces separate', () => {
    const real = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const demo = seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
    seedAnomalyFixture(tdb.db, real.id, 0);
    const demoReport = detectAnomalies(tdb.db, demo.id);
    expect(demoReport.data_mode).toBe('demo');
    expect(demoReport.anomalies).toHaveLength(0);
  });
});
