import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getDailySpendAndLeads,
  getOverviewKpis,
  getRevenueBySource,
  WorkspaceNotFoundError,
} from '@dmad/core';
import {
  createTestDb,
  insertCampaign,
  insertMetric,
  seedAnomalyFixture,
  seedKpiFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

describe('KPI engine — Owner Overview', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function kpiMap(workspaceId: string, range = RANGE) {
    const response = getOverviewKpis(tdb.db, workspaceId, range);
    return new Map(response.kpis.map((kpi) => [kpi.key, kpi]));
  }

  it('matches the frozen fixture ground truth exactly', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const response = getOverviewKpis(tdb.db, ws.id, RANGE);

    expect(response.workspace_id).toBe(ws.id);
    expect(response.data_mode).toBe('real');
    expect(response.kpis).toHaveLength(8);
    const kpis = kpiMap(ws.id);
    expect(kpis.get('leads')?.value).toBe(40);
    expect(kpis.get('cpl')?.value).toBe(2500);
    expect(kpis.get('lead_to_customer_rate')?.value).toBe(0.25);
    expect(kpis.get('cac')?.value).toBe(10000);
    expect(kpis.get('roas')?.value).toBe(4);
    expect(kpis.get('revenue_by_source')?.value).toBe(400000);
    // No GA4 data and no budget: uncomputable KPIs are null, not zero.
    expect(kpis.get('conversion_rate')?.value).toBeNull();
    expect(kpis.get('spend_vs_budget_pacing')?.value).toBeNull();
    // Money KPIs carry the workspace currency; ratios do not.
    expect(kpis.get('cpl')?.currency).toBe('USD');
    expect(kpis.get('leads')?.currency).toBeUndefined();
    // Provenance: every KPI names its source batch and label.
    expect(kpis.get('cpl')?.batch_ids).toHaveLength(2);
    expect(kpis.get('cpl')?.source_labels).toContain('fixture-meta-ads.csv');
    expect(kpis.get('cpl')?.source_labels).toContain('fixture-crm.csv');
  });

  it('returns cpl null when leads sum to zero, and cac still computes', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const ads = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'meta_ads',
      filename: 'ads.csv',
    });
    const crm = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'crm_revenue',
      filename: 'crm.csv',
    });
    for (let day = 1; day <= 10; day += 1) {
      const date = `2026-10-${String(day).padStart(2, '0')}`;
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: ads.sourceId,
        batchId: ads.batchId,
        channel: 'meta_ads',
        metricDate: date,
        metricName: 'spend_cents',
        metricValue: 10000,
        unit: 'currency_cents',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: crm.sourceId,
        batchId: crm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'leads',
        metricValue: 0,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: crm.sourceId,
        batchId: crm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'new_customers',
        metricValue: 1,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
    }
    const kpis = kpiMap(ws.id);
    // Leads rows exist with a zero sum: leads is a real 0, cpl is null.
    expect(kpis.get('leads')?.value).toBe(0);
    expect(kpis.get('cpl')?.value).toBeNull();
    expect(kpis.get('lead_to_customer_rate')?.value).toBeNull();
    expect(kpis.get('cac')?.value).toBe(10000);
  });

  it('computes period-over-period deltas against the previous equal window', () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      monthlyBudgetCents: 200000,
    });
    // Previous window: 2026-09-21..30, half the spend, half the revenue.
    const prevAds = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'meta_ads',
      filename: 'prev-ads.csv',
    });
    const prevCrm = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'crm_revenue',
      filename: 'prev-crm.csv',
    });
    for (let day = 21; day <= 30; day += 1) {
      const date = `2026-09-${day}`;
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: prevAds.sourceId,
        batchId: prevAds.batchId,
        channel: 'meta_ads',
        metricDate: date,
        metricName: 'spend_cents',
        metricValue: 5000,
        unit: 'currency_cents',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: prevCrm.sourceId,
        batchId: prevCrm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'leads',
        metricValue: 4,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: prevCrm.sourceId,
        batchId: prevCrm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'new_customers',
        metricValue: 1,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: prevCrm.sourceId,
        batchId: prevCrm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'revenue_cents',
        metricValue: 20000,
        unit: 'currency_cents',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
    }
    seedKpiFixture(tdb.db, ws.id, 0);
    const kpis = kpiMap(ws.id);
    // CPL 2500 vs 1250 -> +100%; CAC 10000 vs 5000 -> +100%.
    expect(kpis.get('cpl')?.delta_pct).toBeCloseTo(100, 9);
    expect(kpis.get('cac')?.delta_pct).toBeCloseTo(100, 9);
    // Leads 40 vs 40, rate 0.25 vs 0.25, ROAS 4 vs 4 -> 0%.
    expect(kpis.get('leads')?.delta_pct).toBeCloseTo(0, 9);
    expect(kpis.get('lead_to_customer_rate')?.delta_pct).toBeCloseTo(0, 9);
    expect(kpis.get('roas')?.delta_pct).toBeCloseTo(0, 9);
    // Pacing 0.5 vs 0.25 -> +100%.
    expect(kpis.get('spend_vs_budget_pacing')?.value).toBeCloseTo(0.5, 9);
    expect(kpis.get('spend_vs_budget_pacing')?.delta_pct).toBeCloseTo(100, 9);
  });

  it('returns null deltas when the previous window has no data', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const kpis = kpiMap(ws.id);
    expect(kpis.get('cpl')?.delta_pct).toBeNull();
    expect(kpis.get('leads')?.delta_pct).toBeNull();
  });

  it('never mixes demo and real data (R6)', () => {
    const real = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const demo = seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
    seedKpiFixture(tdb.db, real.id, 0);
    // Demo workspace gets half the spend, double the leads.
    const demoAds = seedSourceAndBatch(tdb.db, {
      workspaceId: demo.id,
      channel: 'meta_ads',
      filename: 'demo-ads.csv',
    });
    const demoCrm = seedSourceAndBatch(tdb.db, {
      workspaceId: demo.id,
      channel: 'crm_revenue',
      filename: 'demo-crm.csv',
    });
    for (let day = 1; day <= 10; day += 1) {
      const date = `2026-10-${String(day).padStart(2, '0')}`;
      insertMetric(tdb.db, {
        workspaceId: demo.id,
        sourceId: demoAds.sourceId,
        batchId: demoAds.batchId,
        channel: 'meta_ads',
        metricDate: date,
        metricName: 'spend_cents',
        metricValue: 5000,
        unit: 'currency_cents',
        metricClass: 'kpi_input',
        isDemo: 1,
      });
      insertMetric(tdb.db, {
        workspaceId: demo.id,
        sourceId: demoCrm.sourceId,
        batchId: demoCrm.batchId,
        channel: 'crm_revenue',
        metricDate: date,
        metricName: 'leads',
        metricValue: 8,
        unit: 'count',
        metricClass: 'kpi_input',
        isDemo: 1,
      });
    }
    const realKpis = kpiMap(real.id);
    const demoKpis = kpiMap(demo.id);
    expect(realKpis.get('cpl')?.value).toBe(2500);
    expect(realKpis.get('leads')?.value).toBe(40);
    expect(demoKpis.get('cpl')?.value).toBe(625);
    expect(demoKpis.get('leads')?.value).toBe(80);
    expect(getOverviewKpis(tdb.db, demo.id, RANGE).data_mode).toBe('demo');
    expect(getOverviewKpis(tdb.db, real.id, RANGE).data_mode).toBe('real');
  });

  it('returns all 8 KPIs as null for an empty workspace', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0 });
    const response = getOverviewKpis(tdb.db, ws.id, RANGE);
    expect(response.kpis).toHaveLength(8);
    expect(response.kpis.every((kpi) => kpi.value === null)).toBe(true);
    expect(response.kpis.every((kpi) => kpi.delta_pct === null)).toBe(true);
  });

  it('throws for an unknown workspace and an inverted date range', () => {
    expect(() => getOverviewKpis(tdb.db, 'ws_missing', RANGE)).toThrow(
      WorkspaceNotFoundError,
    );
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    expect(() =>
      getOverviewKpis(tdb.db, ws.id, {
        start_date: '2026-10-10',
        end_date: '2026-10-01',
      }),
    ).toThrow();
  });
});

describe('KPI engine — revenue by source', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('groups revenue and customers by campaign source, unattributed last', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const crm = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'crm_revenue',
      filename: 'crm.csv',
    });
    const googleId = insertCampaign(tdb.db, {
      workspaceId: ws.id,
      sourceId: crm.sourceId,
      channel: 'crm_revenue',
      name: 'Google',
      isDemo: 0,
    });
    const metaId = insertCampaign(tdb.db, {
      workspaceId: ws.id,
      sourceId: crm.sourceId,
      channel: 'crm_revenue',
      name: 'Meta',
      isDemo: 0,
    });
    const rows: Array<{
      campaignId: string | null;
      metricName: string;
      value: number;
    }> = [
      { campaignId: googleId, metricName: 'revenue_cents', value: 300000 },
      { campaignId: googleId, metricName: 'new_customers', value: 6 },
      { campaignId: metaId, metricName: 'revenue_cents', value: 100000 },
      { campaignId: metaId, metricName: 'new_customers', value: 4 },
      { campaignId: null, metricName: 'revenue_cents', value: 50000 },
    ];
    for (const row of rows) {
      insertMetric(tdb.db, {
        workspaceId: ws.id,
        sourceId: crm.sourceId,
        batchId: crm.batchId,
        campaignId: row.campaignId,
        channel: 'crm_revenue',
        metricDate: '2026-10-05',
        metricName: row.metricName,
        metricValue: row.value,
        unit:
          row.metricName === 'revenue_cents' ? 'currency_cents' : 'count',
        metricClass: 'kpi_input',
        isDemo: 0,
      });
    }
    const report = getRevenueBySource(tdb.db, ws.id, RANGE);
    expect(report.data_mode).toBe('real');
    expect(report.sources).toEqual([
      { source: 'Google', revenue_cents: 300000, customers: 6 },
      { source: 'Meta', revenue_cents: 100000, customers: 4 },
      { source: 'Unattributed', revenue_cents: 50000, customers: 0 },
    ]);
  });

  it('returns an empty source list when no revenue rows exist', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const report = getRevenueBySource(tdb.db, ws.id, RANGE);
    expect(report.sources).toEqual([]);
  });
});

describe('KPI engine — daily spend/leads series (P4 input)', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('computes daily CPL from the anomaly fixture: flat 2000, spike 4500', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const series = getDailySpendAndLeads(tdb.db, ws.id, {
      start_date: '2026-10-01',
      end_date: '2026-10-29',
    });
    expect(series).toHaveLength(29);
    expect(series.every((row) => row.hasData)).toBe(true);
    expect(series.slice(0, 28).every((row) => row.cplCents === 2000)).toBe(true);
    const spike = series[28];
    expect(spike?.date).toBe('2026-10-29');
    expect(spike?.spendCents).toBe(4500);
    expect(spike?.leads).toBe(1);
    expect(spike?.cplCents).toBe(4500);
  });

  it('marks days without rows as no-data with null CPL', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const series = getDailySpendAndLeads(tdb.db, ws.id, {
      start_date: '2026-10-01',
      end_date: '2026-10-31',
    });
    expect(series).toHaveLength(31);
    const gap = series[29];
    expect(gap?.date).toBe('2026-10-30');
    expect(gap?.hasData).toBe(false);
    expect(gap?.spendCents).toBe(0);
    expect(gap?.leads).toBe(0);
    expect(gap?.cplCents).toBeNull();
  });
});
