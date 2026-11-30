import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeAlert,
  createAlert,
  createGeminiClient,
  draftRecommendations,
  getActivityLog,
  getReportRow,
  logActivity,
  parseReportSnapshot,
  type GeminiClient,
  type PdfBrowserFactory,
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
import { createMcpRegistry } from '../../apps/mcp/src/server';
import type { McpContext } from '../../apps/mcp/src/tools/types';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

function noKeyClient(): GeminiClient {
  return createGeminiClient({});
}

function fakeAiClient(text: string): GeminiClient {
  return createGeminiClient({
    apiKey: 'test-key',
    generateContent: async () => ({ text }),
  });
}

function fakePdfFactory(): PdfBrowserFactory {
  return async () => new TextEncoder().encode('%PDF-1.4 fake pdf bytes');
}

describe('MCP tools — get_kpis', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function registry(ctxOverrides: Partial<McpContext> = {}) {
    return createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
      ...ctxOverrides,
    });
  }

  it('returns the 8 overview KPIs with exact fixture values and provenance', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await registry().callTool('get_kpis', {
      workspace_id: ws.id,
      ...RANGE,
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      workspace_id: string;
      data_mode: string;
      kpis: { key: string; value: number | null; batch_ids: string[] }[];
    };
    expect(payload.workspace_id).toBe(ws.id);
    expect(payload.data_mode).toBe('real');
    expect(payload.kpis).toHaveLength(8);
    const byKey = new Map(payload.kpis.map((kpi) => [kpi.key, kpi]));
    expect(byKey.get('cpl')?.value).toBe(2500);
    expect(byKey.get('leads')?.value).toBe(40);
    expect(byKey.get('roas')?.value).toBe(4);
    expect(byKey.get('cpl')?.batch_ids.length).toBeGreaterThan(0);
  });

  it('returns a channel report with diagnostics for one channel', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await registry().callTool('get_kpis', {
      workspace_id: ws.id,
      ...RANGE,
      channel: 'email',
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      channel: string;
      data_mode: string;
      kpis: unknown[];
      diagnostics: { key: string; metric_class: string }[];
    };
    expect(payload.channel).toBe('email');
    expect(payload.data_mode).toBe('real');
    const openRate = payload.diagnostics.find(
      (d) => d.key === 'email_open_rate',
    );
    expect(openRate?.metric_class).toBe('diagnostic');
  });

  it('keeps demo and real workspaces isolated (R6)', async () => {
    const real = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const demo = seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
    seedKpiFixture(tdb.db, real.id, 0);
    seedKpiFixture(tdb.db, demo.id, 1);
    const reg = registry();
    const realResult = await reg.callTool('get_kpis', {
      workspace_id: real.id,
      ...RANGE,
    });
    const demoResult = await reg.callTool('get_kpis', {
      workspace_id: demo.id,
      ...RANGE,
    });
    const realPayload = realResult.structuredContent as unknown as {
      data_mode: string;
      kpis: { key: string; value: number | null }[];
    };
    const demoPayload = demoResult.structuredContent as unknown as {
      data_mode: string;
    };
    expect(realPayload.data_mode).toBe('real');
    expect(demoPayload.data_mode).toBe('demo');
    expect(
      realPayload.kpis.find((kpi) => kpi.key === 'cpl')?.value,
    ).toBe(2500);
  });

  it('returns a tool error for an unknown workspace', async () => {
    const result = await registry().callTool('get_kpis', {
      workspace_id: 'ws_missing',
      ...RANGE,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('workspace not found');
  });

  it('returns a tool error for invalid input', async () => {
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const result = await registry().callTool('get_kpis', {
      workspace_id: 'ws_real',
      start_date: '2026-10-10',
      end_date: '2026-10-01',
    });
    expect(result.isError).toBe(true);
  });

  it('records each call in the activity log (R17)', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    await registry().callTool('get_kpis', { workspace_id: ws.id, ...RANGE });
    const entries = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      entries.some(
        (entry) =>
          entry.actorType === 'mcp_agent' && entry.action === 'mcp.get_kpis',
      ),
    ).toBe(true);
  });
});

describe('MCP tools — list_campaigns', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function seedCampaignFixture(workspaceId: string, isDemo: 0 | 1) {
    const ads = seedSourceAndBatch(tdb.db, {
      workspaceId,
      channel: 'meta_ads',
      filename: 'fixture-campaigns.csv',
      dateMin: '2026-10-01',
      dateMax: '2026-10-10',
      rowCount: 10,
    });
    const crm = seedSourceAndBatch(tdb.db, {
      workspaceId,
      channel: 'crm_revenue',
      filename: 'fixture-campaigns-crm.csv',
      dateMin: '2026-10-01',
      dateMax: '2026-10-10',
      rowCount: 10,
    });
    const campaignId = insertCampaign(tdb.db, {
      workspaceId,
      sourceId: ads.sourceId,
      channel: 'meta_ads',
      name: 'Meta Prospecting',
      isDemo,
    });
    const otherId = insertCampaign(tdb.db, {
      workspaceId,
      sourceId: ads.sourceId,
      channel: 'meta_ads',
      name: 'Meta Retargeting',
      isDemo,
    });
    for (let day = 1; day <= 10; day += 1) {
      const date = `2026-10-${String(day).padStart(2, '0')}`;
      const metric = (
        sourceId: string,
        batchId: string,
        channel: string,
        metricName: string,
        value: number,
        unit: 'count' | 'currency_cents',
        campaign: string | null,
      ) =>
        insertMetric(tdb.db, {
          workspaceId,
          sourceId,
          batchId,
          channel,
          metricDate: date,
          metricName,
          metricValue: value,
          unit,
          metricClass: 'kpi_input',
          isDemo,
          campaignId: campaign,
        });
      metric(ads.sourceId, ads.batchId, 'meta_ads', 'spend_cents', 1000, 'currency_cents', campaignId);
      metric(ads.sourceId, ads.batchId, 'meta_ads', 'leads', 1, 'count', campaignId);
      metric(ads.sourceId, ads.batchId, 'meta_ads', 'meta_results', 1, 'count', campaignId);
      metric(crm.sourceId, crm.batchId, 'crm_revenue', 'revenue_cents', 4000, 'currency_cents', campaignId);
      metric(ads.sourceId, ads.batchId, 'meta_ads', 'spend_cents', 500, 'currency_cents', otherId);
    }
    return { campaignId, otherId };
  }

  it('aggregates spend, leads, conversions, CPL, ROAS, and sources per campaign', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedCampaignFixture(ws.id, 0);
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
    }).callTool('list_campaigns', { workspace_id: ws.id, ...RANGE });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      data_mode: string;
      campaigns: {
        name: string;
        spend_cents: number;
        leads: number;
        conversions: number;
        cpl_cents: number | null;
        roas: number | null;
        sources: string[];
      }[];
    };
    expect(payload.data_mode).toBe('real');
    expect(payload.campaigns).toHaveLength(2);
    const main = payload.campaigns.find((c) => c.name === 'Meta Prospecting');
    expect(main?.spend_cents).toBe(10000);
    expect(main?.leads).toBe(10);
    expect(main?.conversions).toBe(10);
    expect(main?.cpl_cents).toBe(1000);
    expect(main?.roas).toBe(4);
    expect(main?.sources).toContain('fixture-campaigns.csv');
  });

  it('sorts by CPL ascending with nulls last, and honours the channel filter', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedCampaignFixture(ws.id, 0);
    const reg = createMcpRegistry({ db: tdb.db, actorId: 'mcp-test' });
    const sorted = await reg.callTool('list_campaigns', {
      workspace_id: ws.id,
      ...RANGE,
      sort_by: 'cpl',
    });
    const payload = sorted.structuredContent as unknown as {
      campaigns: { name: string; cpl_cents: number | null }[];
    };
    expect(payload.campaigns[0]?.name).toBe('Meta Prospecting');
    const filtered = await reg.callTool('list_campaigns', {
      workspace_id: ws.id,
      ...RANGE,
      channel: 'ga4',
    });
    const filteredPayload = filtered.structuredContent as unknown as {
      campaigns: unknown[];
    };
    expect(filteredPayload.campaigns).toHaveLength(0);
  });

  it('never lists another workspace’s campaigns', async () => {
    const a = seedWorkspace(tdb.db, { id: 'ws_a', isDemo: 0 });
    const b = seedWorkspace(tdb.db, { id: 'ws_b', isDemo: 0 });
    seedCampaignFixture(a.id, 0);
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
    }).callTool('list_campaigns', { workspace_id: b.id, ...RANGE });
    const payload = result.structuredContent as unknown as {
      campaigns: unknown[];
    };
    expect(payload.campaigns).toHaveLength(0);
  });

  it('returns an empty list, not an error, for a workspace with no campaigns', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
    }).callTool('list_campaigns', { workspace_id: ws.id, ...RANGE });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      campaigns: unknown[];
    };
    expect(payload.campaigns).toHaveLength(0);
  });
});

describe('MCP tools — anomaly_report', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('flags the fixture spike with z_score above 2.5', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
    }).callTool('anomaly_report', { workspace_id: ws.id });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      data_mode: string;
      anomalies: { date: string; z_score: number; severity: string }[];
    };
    expect(payload.data_mode).toBe('real');
    const spike = payload.anomalies.find((a) => a.date === '2026-10-29');
    expect(spike).toBeDefined();
    expect(Math.abs(spike?.z_score ?? 0)).toBeGreaterThan(2.5);
  });

  it('filters by severity and returns none on a flat baseline', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const reg = createMcpRegistry({ db: tdb.db, actorId: 'mcp-test' });
    const critical = await reg.callTool('anomaly_report', {
      workspace_id: ws.id,
      severity: 'critical',
    });
    const payload = critical.structuredContent as unknown as {
      anomalies: { severity: string }[];
    };
    expect(
      payload.anomalies.every((a) => a.severity === 'critical'),
    ).toBe(true);
    expect(payload.anomalies.length).toBeGreaterThan(0);
    const info = await reg.callTool('anomaly_report', {
      workspace_id: ws.id,
      severity: 'info',
    });
    const infoPayload = info.structuredContent as unknown as {
      anomalies: unknown[];
    };
    expect(infoPayload.anomalies).toHaveLength(0);
  });

  it('rejects an invalid lookback_days', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
    }).callTool('anomaly_report', { workspace_id: ws.id, lookback_days: 0 });
    expect(result.isError).toBe(true);
  });
});

describe('MCP tools — generate_report', () => {
  let tdb: TestDb;
  let pdfDir: string;

  beforeEach(() => {
    tdb = createTestDb();
    pdfDir = mkdtempSync(join(tmpdir(), 'dmad-mcp-pdf-'));
  });

  afterEach(() => {
    tdb.cleanup();
    rmSync(pdfDir, { recursive: true, force: true });
  });

  function registry(ctxOverrides: Partial<McpContext> = {}) {
    return createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
      pdfDir,
      ...ctxOverrides,
    });
  }

  it('creates a JSON report with skipped AI status and no pdf_path', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await registry().callTool('generate_report', {
      workspace_id: ws.id,
      period_start: '2026-10-01',
      period_end: '2026-10-10',
      format: 'json',
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      report_id: string;
      data_mode: string;
      ai_status: string;
      pdf_path?: string;
      snapshot_summary: { kpi_count: number; channel_count: number };
    };
    expect(payload.data_mode).toBe('real');
    expect(payload.ai_status).toBe('skipped');
    expect(payload.pdf_path).toBeUndefined();
    expect(payload.snapshot_summary.kpi_count).toBe(8);
    expect(payload.snapshot_summary.channel_count).toBe(7);
    const row = getReportRow(tdb.db, payload.report_id);
    expect(row).not.toBeNull();
    expect(row?.pdfPath).toBeNull();
  });

  it('renders a PDF through the injected factory and records pdf_path', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await registry({
      browserFactory: fakePdfFactory(),
    }).callTool('generate_report', {
      workspace_id: ws.id,
      period_start: '2026-10-01',
      period_end: '2026-10-10',
      format: 'pdf',
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      report_id: string;
      pdf_path: string;
    };
    expect(payload.pdf_path).toBeDefined();
    expect(existsSync(payload.pdf_path)).toBe(true);
    expect(readFileSync(payload.pdf_path, 'utf8').startsWith('%PDF-')).toBe(true);
    const row = getReportRow(tdb.db, payload.report_id);
    expect(row?.pdfPath).toBe(payload.pdf_path);
  });

  it('stores the AI summary only when P5 actually generated it (R21)', async () => {
    // Consent ON for both cases, so the only difference is the client:
    // a working fake client (generated) vs no key (fallback_no_quota).
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      aiDataConsent: 1,
    });
    seedKpiFixture(tdb.db, ws.id, 0);
    const generated = await registry({ gemini: fakeAiClient('AI weekly words.') }).callTool(
      'generate_report',
      {
        workspace_id: ws.id,
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'json',
        include_ai_summary: true,
      },
    );
    const generatedPayload = generated.structuredContent as unknown as {
      report_id: string;
      ai_status: string;
    };
    expect(generatedPayload.ai_status).toBe('generated');
    const generatedSnapshot = parseReportSnapshot(
      getReportRow(tdb.db, generatedPayload.report_id)?.snapshotJson ?? null,
      generatedPayload.report_id,
    );
    expect(generatedSnapshot.ai_summary).toContain('AI weekly words.');

    const fallback = await registry({ gemini: noKeyClient() }).callTool(
      'generate_report',
      {
        workspace_id: ws.id,
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'json',
        include_ai_summary: true,
      },
    );
    const fallbackPayload = fallback.structuredContent as unknown as {
      report_id: string;
      ai_status: string;
    };
    expect(fallbackPayload.ai_status).toBe('fallback_no_quota');
    const fallbackSnapshot = parseReportSnapshot(
      getReportRow(tdb.db, fallbackPayload.report_id)?.snapshotJson ?? null,
      fallbackPayload.report_id,
    );
    expect(fallbackSnapshot.ai_summary).toBeNull();
  });
});

describe('MCP tools — ask_analytics', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('answers a CPL question with exact grounded numbers', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
      gemini: noKeyClient(),
    }).callTool('ask_analytics', {
      workspace_id: ws.id,
      question: 'What is my cost per lead?',
      ...RANGE,
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      unanswerable: boolean;
      ai_status: string;
      grounded_metrics: { key: string; value: number | null }[];
      data_mode: string;
    };
    expect(payload.unanswerable).toBe(false);
    expect(payload.data_mode).toBe('real');
    expect(
      payload.grounded_metrics.find((m) => m.key === 'cpl')?.value,
    ).toBe(2500);
  });

  it('returns unanswerable for a channel with no data, naming the import', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
      gemini: noKeyClient(),
    }).callTool('ask_analytics', {
      workspace_id: ws.id,
      question: 'What are my non-brand organic clicks?',
      ...RANGE,
    });
    const payload = result.structuredContent as unknown as {
      unanswerable: boolean;
      answer: string;
    };
    expect(payload.unanswerable).toBe(true);
    expect(payload.answer).toContain('Search Console');
  });
});

describe('MCP tools — list_alerts, get_recommendations, get_activity_log', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function registry(ctxOverrides: Partial<McpContext> = {}) {
    return createMcpRegistry({
      db: tdb.db,
      actorId: 'mcp-test',
      ...ctxOverrides,
    });
  }

  it('lists alerts newest-first and filters by status', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const first = await createAlert(tdb.db, {
      workspaceId: ws.id,
      type: 'goal_breach',
      severity: 'warning',
      channel: null,
      kpiKey: 'cpl',
      title: 'Goal breached: CPL above 2000',
      explanation: 'CPL was 2500.',
      observedValue: 2500,
      expectedValue: 2000,
      dateRange: RANGE,
    });
    await createAlert(tdb.db, {
      workspaceId: ws.id,
      type: 'goal_breach',
      severity: 'critical',
      channel: null,
      kpiKey: 'cpl',
      title: 'Goal breached: CPL above 3000',
      explanation: 'CPL was 4500.',
      observedValue: 4500,
      expectedValue: 3000,
      dateRange: RANGE,
    });
    acknowledgeAlert(tdb.db, first.alert.id, 'user_owner');
    const reg = registry();
    const all = await reg.callTool('list_alerts', { workspace_id: ws.id });
    const allPayload = all.structuredContent as unknown as {
      data_mode: string;
      alerts: { id: string; status: string }[];
    };
    expect(allPayload.data_mode).toBe('real');
    expect(allPayload.alerts).toHaveLength(2);
    const acknowledged = await reg.callTool('list_alerts', {
      workspace_id: ws.id,
      status: 'acknowledged',
    });
    const ackPayload = acknowledged.structuredContent as unknown as {
      alerts: { id: string }[];
    };
    expect(ackPayload.alerts).toHaveLength(1);
    expect(ackPayload.alerts[0]?.id).toBe(first.alert.id);
  });

  it('returns drafted recommendations with requires_owner_approval true', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    await draftRecommendations(tdb.db, ws.id, RANGE, {
      gemini: noKeyClient(),
    });
    const result = await registry().callTool('get_recommendations', {
      workspace_id: ws.id,
    });
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent as unknown as {
      data_mode: string;
      recommendations: {
        status: string;
        requires_owner_approval: boolean;
        title: string;
      }[];
    };
    expect(payload.data_mode).toBe('real');
    expect(payload.recommendations.length).toBeGreaterThan(0);
    expect(
      payload.recommendations.every((r) => r.requires_owner_approval === true),
    ).toBe(true);
    expect(
      payload.recommendations.every((r) => r.status === 'draft'),
    ).toBe(true);
  });

  it('returns the activity log newest-first with limit and actor filters', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    logActivity(tdb.db, {
      workspaceId: ws.id,
      actorType: 'user',
      actorId: 'user_owner',
      action: 'manual.note',
      status: 'success',
      summary: 'first',
    });
    logActivity(tdb.db, {
      workspaceId: ws.id,
      actorType: 'autonomous_worker',
      actorId: 'worker',
      action: 'job.ran',
      status: 'success',
      summary: 'second',
    });
    const reg = registry();
    const all = await reg.callTool('get_activity_log', {
      workspace_id: ws.id,
    });
    const allPayload = all.structuredContent as unknown as {
      data_mode: string;
      entries: { action: string }[];
    };
    expect(allPayload.data_mode).toBe('real');
    expect(allPayload.entries.map((e) => e.action)).toEqual([
      'job.ran',
      'manual.note',
    ]);
    const limited = await reg.callTool('get_activity_log', {
      workspace_id: ws.id,
      limit: 1,
      actor_type: 'user',
    });
    const limitedPayload = limited.structuredContent as unknown as {
      entries: { action: string }[];
    };
    expect(limitedPayload.entries).toHaveLength(1);
    expect(limitedPayload.entries[0]?.action).toBe('manual.note');
  });

  it('does not list its own call inside a get_activity_log result', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    logActivity(tdb.db, {
      workspaceId: ws.id,
      actorType: 'user',
      actorId: 'user_owner',
      action: 'manual.note',
      status: 'success',
      summary: 'only entry',
    });
    const result = await registry().callTool('get_activity_log', {
      workspace_id: ws.id,
    });
    const payload = result.structuredContent as unknown as {
      entries: { action: string }[];
    };
    expect(payload.entries.map((e) => e.action)).toEqual(['manual.note']);
    // The call itself was still recorded, after the handler returned.
    const after = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      after.some((entry) => entry.action === 'mcp.get_activity_log'),
    ).toBe(true);
  });
});
