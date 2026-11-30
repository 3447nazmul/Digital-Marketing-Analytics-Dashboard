import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getChannelReport,
  getEcommerceOverlay,
} from '@dmad/core';
import {
  createTestDb,
  insertMetric,
  seedKpiFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import type { AppDatabase } from '@dmad/core';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

type Unit = 'count' | 'currency_cents' | 'ratio';
type MetricClass = 'kpi_input' | 'diagnostic' | 'signal';

interface RowSpec {
  metricName: string;
  value: number;
  unit: Unit;
  metricClass: MetricClass;
}

function dates(startDay: number, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(`2026-10-${String(startDay + i).padStart(2, '0')}`);
  }
  return out;
}

/** Seed one row per day per spec for a channel. */
function seedChannel(
  db: AppDatabase,
  workspaceId: string,
  isDemo: 0 | 1,
  channel: string,
  specs: RowSpec[],
): void {
  const { sourceId, batchId } = seedSourceAndBatch(db, {
    workspaceId,
    channel,
    filename: `${channel}-fixture.csv`,
  });
  for (const date of dates(1, 10)) {
    for (const spec of specs) {
      insertMetric(db, {
        workspaceId,
        sourceId,
        batchId,
        channel,
        metricDate: date,
        metricName: spec.metricName,
        metricValue: spec.value,
        unit: spec.unit,
        metricClass: spec.metricClass,
        isDemo,
      });
    }
  }
}

describe('channel reports', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('GA4: key events + conversion rate KPIs, sessions/bounce diagnostics', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'ga4', [
      { metricName: 'sessions', value: 100, unit: 'count', metricClass: 'diagnostic' },
      { metricName: 'ga4_key_events', value: 10, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'bounce_rate', value: 0.4, unit: 'ratio', metricClass: 'diagnostic' },
      { metricName: 'ga4_organic_key_events', value: 3, unit: 'count', metricClass: 'kpi_input' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'ga4', RANGE);
    expect(report.channel).toBe('ga4');
    expect(report.data_mode).toBe('real');
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(report.kpis).toHaveLength(2);
    expect(kpis.get('ga4_key_events')?.value).toBe(100);
    expect(kpis.get('ga4_conversion_rate')?.value).toBeCloseTo(0.1, 9);
    // Organic key events belong to the SEO report, not the GA4 report.
    expect(report.kpis.some((kpi) => kpi.key === 'ga4_organic_key_events')).toBe(false);
    const diagnostics = new Map(report.diagnostics.map((d) => [d.label, d]));
    expect(diagnostics.get('Sessions')?.value).toBe(1000);
    expect(diagnostics.get('Bounce rate')?.value).toBeCloseTo(0.4, 9);
    expect([...diagnostics.values()].every((d) => d.metric_class === 'diagnostic')).toBe(true);
  });

  it('Google Ads: conversions are never polluted by GA4 key events (R7)', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'ga4', [
      { metricName: 'sessions', value: 100, unit: 'count', metricClass: 'diagnostic' },
      { metricName: 'ga4_key_events', value: 100, unit: 'count', metricClass: 'kpi_input' },
    ]);
    seedChannel(tdb.db, ws.id, 0, 'google_ads', [
      { metricName: 'spend_cents', value: 10000, unit: 'currency_cents', metricClass: 'kpi_input' },
      { metricName: 'google_ads_conversions', value: 5, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'impressions', value: 1000, unit: 'count', metricClass: 'signal' },
      { metricName: 'clicks', value: 100, unit: 'count', metricClass: 'signal' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'google_ads', RANGE);
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('google_ads_conversions')?.value).toBe(50);
    expect(kpis.get('google_ads_cost_per_qualified_conversion')?.value).toBe(2000);
    // Signals never appear in the report.
    expect(report.diagnostics).toHaveLength(0);
    expect(report.kpis).toHaveLength(2);
  });

  it('Meta Ads: cost per result KPI, frequency/CPM diagnostics, no vanity signals', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'meta_ads', [
      { metricName: 'spend_cents', value: 5000, unit: 'currency_cents', metricClass: 'kpi_input' },
      { metricName: 'meta_results', value: 10, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'frequency', value: 1.5, unit: 'ratio', metricClass: 'diagnostic' },
      { metricName: 'meta_cpm', value: 800, unit: 'currency_cents', metricClass: 'diagnostic' },
      { metricName: 'reach', value: 900, unit: 'count', metricClass: 'signal' },
      { metricName: 'likes', value: 12, unit: 'count', metricClass: 'signal' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'meta_ads', RANGE);
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('meta_results')?.value).toBe(100);
    expect(kpis.get('meta_cost_per_result')?.value).toBe(500);
    const diagnostics = new Map(report.diagnostics.map((d) => [d.label, d]));
    expect(diagnostics.get('Frequency')?.value).toBeCloseTo(1.5, 9);
    expect(diagnostics.get('Cost per 1,000 impressions (CPM)')?.value).toBe(800);
    expect([...diagnostics.keys()].some((label) => /reach|likes/i.test(label))).toBe(false);
  });

  it('Social: only cost per qualified lead is a KPI; followers/reach never promote (R8)', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'social', [
      { metricName: 'spend_cents', value: 2000, unit: 'currency_cents', metricClass: 'kpi_input' },
      { metricName: 'linkedin_leads', value: 4, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'followers', value: 50, unit: 'count', metricClass: 'signal' },
      { metricName: 'impressions', value: 2000, unit: 'count', metricClass: 'signal' },
      { metricName: 'reach', value: 1500, unit: 'count', metricClass: 'signal' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'social', RANGE);
    expect(report.kpis).toHaveLength(1);
    expect(report.kpis[0]?.key).toBe('linkedin_cost_per_qualified_lead');
    expect(report.kpis[0]?.value).toBe(500);
    expect(report.diagnostics).toHaveLength(0);
  });

  it('Email: open rate is diagnostic-only, never a KPI (R9)', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'email', [
      { metricName: 'email_sends', value: 1000, unit: 'count', metricClass: 'diagnostic' },
      { metricName: 'email_opens', value: 400, unit: 'count', metricClass: 'diagnostic' },
      { metricName: 'email_open_rate', value: 0.4, unit: 'ratio', metricClass: 'diagnostic' },
      { metricName: 'email_unique_clicks', value: 100, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'email_conversions', value: 10, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'email_unsubscribes', value: 2, unit: 'count', metricClass: 'kpi_input' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'email', RANGE);
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('email_unique_clicks')?.value).toBe(1000);
    expect(kpis.get('email_conversions')?.value).toBe(100);
    expect(kpis.get('email_unsubscribes')?.value).toBe(20);
    expect(kpis.has('email_open_rate')).toBe(false);
    const openRate = report.diagnostics.find(
      (d) => d.label === 'Open rate (diagnostic only)',
    );
    expect(openRate?.value).toBeCloseTo(0.4, 9);
    expect(openRate?.metric_class).toBe('diagnostic');
  });

  it('SEO: non-brand clicks KPI plus GA4 organic key events under its own name', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedChannel(tdb.db, ws.id, 0, 'ga4', [
      { metricName: 'sessions', value: 100, unit: 'count', metricClass: 'diagnostic' },
      { metricName: 'ga4_organic_key_events', value: 3, unit: 'count', metricClass: 'kpi_input' },
    ]);
    seedChannel(tdb.db, ws.id, 0, 'seo', [
      { metricName: 'seo_non_brand_organic_clicks', value: 50, unit: 'count', metricClass: 'kpi_input' },
      { metricName: 'seo_impressions', value: 5000, unit: 'count', metricClass: 'signal' },
      { metricName: 'seo_avg_position', value: 3.5, unit: 'ratio', metricClass: 'diagnostic' },
      { metricName: 'seo_ctr', value: 0.05, unit: 'ratio', metricClass: 'diagnostic' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'seo', RANGE);
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('seo_non_brand_organic_clicks')?.value).toBe(500);
    expect(kpis.get('ga4_organic_key_events')?.value).toBe(30);
    const diagnostics = new Map(report.diagnostics.map((d) => [d.label, d]));
    expect(diagnostics.get('Average position')?.value).toBeCloseTo(3.5, 9);
    expect(diagnostics.get('Click-through rate')?.value).toBeCloseTo(0.05, 9);
    expect(report.diagnostics.some((d) => /impression/i.test(d.label))).toBe(false);
  });

  it('CRM/revenue channel: leads + revenue KPIs', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const report = getChannelReport(tdb.db, ws.id, 'crm_revenue', RANGE);
    const kpis = new Map(report.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('leads')?.value).toBe(40);
    expect(kpis.get('revenue_by_source')?.value).toBe(400000);
  });

  it('empty channel reports null KPIs and a valid schema', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const report = getChannelReport(tdb.db, ws.id, 'email', RANGE);
    expect(report.kpis).toHaveLength(3);
    expect(report.kpis.every((kpi) => kpi.value === null)).toBe(true);
    expect(report.diagnostics.every((d) => d.value === null)).toBe(true);
  });

  it('tags demo workspaces as demo', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
    seedChannel(tdb.db, ws.id, 1, 'email', [
      { metricName: 'email_unique_clicks', value: 10, unit: 'count', metricClass: 'kpi_input' },
    ]);
    const report = getChannelReport(tdb.db, ws.id, 'email', RANGE);
    expect(report.data_mode).toBe('demo');
    expect(report.kpis[0]?.value).toBe(100);
  });

  it('rejects unknown channels', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    expect(() =>
      getChannelReport(tdb.db, ws.id, 'tiktok' as never, RANGE),
    ).toThrow();
  });
});

describe('e-commerce overlay', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('margin after ad spend is revenue minus spend; split is null in v1', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const overlay = getEcommerceOverlay(tdb.db, ws.id, RANGE);
    expect(overlay.data_mode).toBe('real');
    const kpis = new Map(overlay.kpis.map((kpi) => [kpi.key, kpi]));
    expect(kpis.get('margin_after_ad_spend')?.value).toBe(300000);
    expect(kpis.get('margin_after_ad_spend')?.currency).toBe('USD');
    expect(kpis.get('new_vs_repeat_customers')?.value).toBeNull();
  });

  it('margin is null when spend data is missing', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const crm = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'crm_revenue',
      filename: 'crm.csv',
    });
    insertMetric(tdb.db, {
      workspaceId: ws.id,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: '2026-10-05',
      metricName: 'revenue_cents',
      metricValue: 400000,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
    const overlay = getEcommerceOverlay(tdb.db, ws.id, RANGE);
    const margin = overlay.kpis.find((kpi) => kpi.key === 'margin_after_ad_spend');
    expect(margin?.value).toBeNull();
  });
});
