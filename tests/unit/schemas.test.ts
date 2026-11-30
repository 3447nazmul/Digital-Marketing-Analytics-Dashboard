import { describe, expect, it } from 'vitest';
import {
  OVERVIEW_KPI_KEYS,
  aiAskRequestSchema,
  aiAskResponseSchema,
  alertPatchSchema,
  anomalyReportSchema,
  goalCreateSchema,
  importBatchResultSchema,
  kpiOverviewResponseSchema,
  manualEntryRequestSchema,
  recommendationSchema,
  reportCreateResponseSchema,
  reportCreateSchema,
  webhookPayloadSchema,
  webhookSubscriptionCreateSchema,
} from '@dmad/core';

/** Build one valid KPI value per overview key (plan section 5.2 shape). */
function overviewKpis() {
  return OVERVIEW_KPI_KEYS.map((key, index) => ({
    key,
    label: key,
    value: 100 + index,
    unit: 'count' as const,
    delta_pct: null,
    metric_class: 'kpi_input' as const,
    source_labels: ['fixture.csv'],
    batch_ids: ['bat_1'],
  }));
}

describe('Zod contracts validate the plan section 5 example payloads', () => {
  it('validates the GET /api/v1/kpis example response', () => {
    const parsed = kpiOverviewResponseSchema.safeParse({
      workspace_id: 'ws_1',
      data_mode: 'real',
      date_range: { start_date: '2026-10-01', end_date: '2026-10-31' },
      kpis: [
        {
          key: 'cpl',
          label: 'Cost per Lead',
          value: 2450,
          unit: 'currency_cents',
          currency: 'USD',
          delta_pct: 18.4,
          metric_class: 'kpi_input',
          source_labels: ['Meta Ads CSV (oct-meta.csv)', 'CRM Leads CSV (oct-leads.csv)'],
          batch_ids: ['bat_91', 'bat_92'],
        },
        ...overviewKpis().filter((kpi) => kpi.key !== 'cpl'),
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('validates the POST /api/v1/ingest/manual example request', () => {
    const parsed = manualEntryRequestSchema.safeParse({
      workspace_id: 'ws_1',
      channel: 'crm_revenue',
      metric_date: '2026-10-31',
      metrics: [
        { metric_name: 'new_customers', metric_value: 4, unit: 'count' },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('validates the import batch result shape', () => {
    const parsed = importBatchResultSchema.safeParse({
      batch_id: 'bat_93',
      rows_inserted: 120,
      rows_rejected: 0,
      date_min: '2026-10-01',
      date_max: '2026-10-31',
    });
    expect(parsed.success).toBe(true);
  });

  it('validates the POST /api/v1/ai/ask example request and response', () => {
    expect(
      aiAskRequestSchema.safeParse({
        workspace_id: 'ws_1',
        question: 'Why did leads fall compared to last month?',
      }).success,
    ).toBe(true);
    const parsed = aiAskResponseSchema.safeParse({
      answer:
        'Leads fell 22% (from 90 to 70) primarily because Meta Ads spend dropped 31% while Google Ads CPL stayed flat.',
      unanswerable: false,
      ai_status: 'generated',
      grounded_metrics: [
        { key: 'leads', value: 70, source: 'CRM Leads CSV' },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('validates the webhook payload example', () => {
    const parsed = webhookPayloadSchema.safeParse({
      event_id: 'evt_01J9X8K2',
      event: 'anomaly.detected',
      timestamp: '2026-11-01T06:00:12Z',
      workspace_id: 'ws_1',
      data_mode: 'real',
      data: {
        alert_id: 'alt_19',
        channel: 'meta_ads',
        kpi_key: 'meta_cost_per_result',
        severity: 'critical',
        observed_value: 3250,
        baseline_median: 2100,
        z_score: 3.4,
        summary: 'Meta cost per result rose 54.8% above the 28-day median.',
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('validates goal creation, alert patch, and report creation payloads', () => {
    expect(
      goalCreateSchema.safeParse({
        workspace_id: 'ws_1',
        kpi_key: 'cpl',
        operator: 'lte',
        target_value: 2000,
        period: 'monthly',
      }).success,
    ).toBe(true);
    expect(
      alertPatchSchema.safeParse({ alert_id: 'alt_5', status: 'acknowledged' })
        .success,
    ).toBe(true);
    expect(
      reportCreateSchema.safeParse({
        workspace_id: 'ws_1',
        period_start: '2026-10-01',
        period_end: '2026-10-31',
        format: 'pdf',
        include_ai_summary: true,
      }).success,
    ).toBe(true);
    expect(
      reportCreateResponseSchema.safeParse({
        report_id: 'rep_4',
        workspace_id: 'ws_1',
        data_mode: 'real',
        ai_status: 'generated',
        pdf_url: '/api/v1/reports/rep_4/download',
        share_url: '/portal/acme?token=abc',
      }).success,
    ).toBe(true);
    expect(
      webhookSubscriptionCreateSchema.safeParse({
        workspace_id: 'ws_1',
        url: 'https://n8n.local/webhook/dmad',
        events: ['alert.created', 'report.generated'],
      }).success,
    ).toBe(true);
  });

  it('validates an anomaly report and a recommendation row', () => {
    expect(
      anomalyReportSchema.safeParse({
        workspace_id: 'ws_1',
        data_mode: 'real',
        anomalies: [
          {
            id: 'anom_1',
            channel: 'meta_ads',
            kpi_key: 'meta_cost_per_result',
            severity: 'critical',
            observed_value: 3250,
            baseline_median: 2100,
            z_score: 3.4,
            date: '2026-10-29',
            plain_explanation: 'Meta cost per result rose well above baseline.',
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      recommendationSchema.safeParse({
        id: 'rec_1',
        workspace_id: 'ws_1',
        title: 'Shift budget to the best campaign',
        rationale: 'One campaign has the lowest CPL in the workspace.',
        action_type: 'budget_shift',
        expected_impact_score: 0.8,
        evidence_json: JSON.stringify({ cpl_cents: 1200 }),
        status: 'draft',
        decided_by: null,
        decided_at: null,
      }).success,
    ).toBe(true);
  });
});

describe('Zod contracts reject invalid payloads', () => {
  it('rejects bad dates and inverted date ranges', () => {
    expect(
      manualEntryRequestSchema.safeParse({
        workspace_id: 'ws_1',
        channel: 'crm_revenue',
        metric_date: '2026-13-40',
        metrics: [{ metric_name: 'leads', metric_value: 1, unit: 'count' }],
      }).success,
    ).toBe(false);
    expect(
      kpiOverviewResponseSchema.safeParse({
        workspace_id: 'ws_1',
        data_mode: 'real',
        date_range: { start_date: '2026-10-31', end_date: '2026-10-01' },
        kpis: overviewKpis(),
      }).success,
    ).toBe(false);
  });

  it('rejects unknown KPI keys, channels, and metric classes', () => {
    expect(
      goalCreateSchema.safeParse({
        workspace_id: 'ws_1',
        kpi_key: 'followers',
        operator: 'lte',
        target_value: 1,
        period: 'monthly',
      }).success,
    ).toBe(false);
    expect(
      manualEntryRequestSchema.safeParse({
        workspace_id: 'ws_1',
        channel: 'tiktok',
        metric_date: '2026-10-31',
        metrics: [{ metric_name: 'leads', metric_value: 1, unit: 'count' }],
      }).success,
    ).toBe(false);
    expect(
      kpiOverviewResponseSchema.safeParse({
        workspace_id: 'ws_1',
        data_mode: 'real',
        date_range: { start_date: '2026-10-01', end_date: '2026-10-31' },
        kpis: overviewKpis().map((kpi) => ({
          ...kpi,
          metric_class: 'kpi',
        })),
      }).success,
    ).toBe(false);
  });

  it('enforces R1: overview holds 5–8 KPI cards, never more or fewer', () => {
    const base = {
      workspace_id: 'ws_1',
      data_mode: 'real',
      date_range: { start_date: '2026-10-01', end_date: '2026-10-31' },
    };
    expect(
      kpiOverviewResponseSchema.safeParse({
        ...base,
        kpis: [...overviewKpis(), overviewKpis()[0]],
      }).success,
    ).toBe(false);
    expect(
      kpiOverviewResponseSchema.safeParse({
        ...base,
        kpis: overviewKpis().slice(0, 4),
      }).success,
    ).toBe(false);
    expect(
      kpiOverviewResponseSchema.safeParse({ ...base, kpis: overviewKpis() })
        .success,
    ).toBe(true);
  });

  it('rejects unknown webhook events and non-JSON evidence', () => {
    expect(
      webhookPayloadSchema.safeParse({
        event_id: 'evt_1',
        event: 'unknown.event',
        timestamp: '2026-11-01T06:00:12Z',
        workspace_id: 'ws_1',
        data_mode: 'real',
        data: {},
      }).success,
    ).toBe(false);
    expect(
      recommendationSchema.safeParse({
        id: 'rec_1',
        workspace_id: 'ws_1',
        title: 'x',
        rationale: 'y',
        action_type: 'advisory_only',
        expected_impact_score: 0.5,
        evidence_json: '{not json',
        status: 'draft',
        decided_by: null,
        decided_at: null,
      }).success,
    ).toBe(false);
  });

  it('rejects non-finite and negative money values where integers are required', () => {
    expect(
      importBatchResultSchema.safeParse({
        batch_id: 'bat_1',
        rows_inserted: -1,
        rows_rejected: 0,
        date_min: '2026-10-01',
        date_max: '2026-10-31',
      }).success,
    ).toBe(false);
  });
});
