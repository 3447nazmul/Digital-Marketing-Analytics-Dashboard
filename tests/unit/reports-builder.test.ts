/**
 * Report snapshot builder tests (P6).
 *
 * Ground truth comes from the frozen P1/P3 fixtures: 10 days, spend
 * $1,000, 40 leads, 10 customers, $4,000 revenue -> CPL 2,500c, ROAS 4.0.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  generateReportSnapshot,
  getActivityLog,
  getReportRow,
  InvalidReportSnapshotError,
  parseReportSnapshot,
  readReportRow,
  reportSnapshotSchema,
  ReportNotFoundError,
  WorkspaceNotFoundError,
} from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const START = '2026-10-01';
const END = '2026-10-10';

describe('Report snapshot builder', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('builds a complete snapshot with exact fixture numbers', () => {
    seedWorkspace(tdb.db, {
      id: 'ws_report',
      isDemo: 0,
      name: 'Acme Test',
      slug: 'acme-test',
      monthlyBudgetCents: 200000,
    });
    seedKpiFixture(tdb.db, 'ws_report', 0);

    const generated = generateReportSnapshot(
      tdb.db,
      'ws_report',
      START,
      END,
      false,
    );

    expect(generated.workspaceId).toBe('ws_report');
    expect(generated.aiStatus).toBe('skipped');
    expect(generated.aiSummary).toBeNull();
    expect(generated.createdBy).toBe('user');

    const { snapshot } = generated;
    expect(snapshot.data_mode).toBe('real');
    expect(snapshot.workspace.name).toBe('Acme Test');
    expect(snapshot.workspace.slug).toBe('acme-test');
    expect(snapshot.workspace.currency).toBe('USD');
    expect(snapshot.period_start).toBe(START);
    expect(snapshot.period_end).toBe(END);

    // Overview: exactly 8 KPIs, exact fixture values (R1, P3 ground truth).
    expect(snapshot.overview.kpis).toHaveLength(8);
    const byKey = new Map(snapshot.overview.kpis.map((kpi) => [kpi.key, kpi]));
    expect(byKey.get('cpl')?.value).toBe(2500);
    expect(byKey.get('leads')?.value).toBe(40);
    expect(byKey.get('roas')?.value).toBe(4);
    expect(byKey.get('cac')?.value).toBe(10000);
    expect(byKey.get('revenue_by_source')?.value).toBe(400000);
    // Provenance on every computed KPI (R10). A null KPI has no input
    // rows, so it honestly carries empty provenance ("No data yet").
    for (const kpi of snapshot.overview.kpis) {
      if (kpi.value !== null) {
        expect(kpi.batch_ids.length).toBeGreaterThan(0);
        expect(kpi.source_labels.length).toBeGreaterThan(0);
      }
    }

    // All 7 channel reports present, tagged with the same mode + range.
    const channelKeys = Object.keys(snapshot.channels);
    expect(channelKeys).toEqual([
      'ga4',
      'google_ads',
      'meta_ads',
      'social',
      'email',
      'seo',
      'crm_revenue',
    ]);
    for (const report of Object.values(snapshot.channels)) {
      expect(report.data_mode).toBe('real');
      expect(report.date_range).toEqual({
        start_date: START,
        end_date: END,
      });
    }

    // Pacing: budget $2,000, spent $1,000 -> ratio 0.5.
    expect(snapshot.pacing).not.toBeNull();
    expect(snapshot.pacing?.budget_cents).toBe(200000);
    expect(snapshot.pacing?.spent_cents).toBe(100000);
    expect(snapshot.pacing?.pacing_ratio).toBe(0.5);

    // Revenue by source: unattributed fixture revenue.
    expect(snapshot.revenue_by_source.sources).toHaveLength(1);
    expect(snapshot.revenue_by_source.sources[0]?.revenue_cents).toBe(400000);
    expect(snapshot.revenue_by_source.sources[0]?.customers).toBe(10);

    // Daily trend: 10 days, exact daily values.
    expect(snapshot.daily).toHaveLength(10);
    expect(snapshot.daily[0]).toEqual({
      date: '2026-10-01',
      spend_cents: 10000,
      leads: 4,
      cpl_cents: 2500,
      has_data: true,
    });

    // The stored row holds the same snapshot JSON, re-validated.
    const row = getReportRow(tdb.db, generated.id);
    expect(row).not.toBeNull();
    expect(row?.snapshotJson).toBe(JSON.stringify(snapshot));
    expect(reportSnapshotSchema.parse(JSON.parse(row?.snapshotJson ?? ''))).toEqual(
      snapshot,
    );
    expect(parseReportSnapshot(row?.snapshotJson ?? null, generated.id)).toEqual(
      snapshot,
    );

    // Activity log records the generation (R17).
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_report' });
    expect(
      entries.some((entry) => entry.action === 'report.generated'),
    ).toBe(true);
  });

  it('tags demo workspaces as demo, never mixing modes', () => {
    seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1, name: 'Demo Co' });
    seedKpiFixture(tdb.db, 'ws_demo', 1);

    const generated = generateReportSnapshot(tdb.db, 'ws_demo', START, END, false);
    expect(generated.snapshot.data_mode).toBe('demo');
    expect(generated.snapshot.overview.data_mode).toBe('demo');
  });

  it('returns null KPIs, never guesses, for a workspace with no data', () => {
    seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0, name: 'Empty Co' });

    const generated = generateReportSnapshot(tdb.db, 'ws_empty', START, END, false);
    expect(generated.snapshot.overview.kpis).toHaveLength(8);
    expect(
      generated.snapshot.overview.kpis.every((kpi) => kpi.value === null),
    ).toBe(true);
    expect(generated.snapshot.pacing).toBeNull();
    expect(generated.snapshot.daily).toHaveLength(10);
    expect(
      generated.snapshot.daily.every((day) => day.has_data === false),
    ).toBe(true);
  });

  it('derives ai_status honestly: generated / fallback_no_quota / skipped', () => {
    seedWorkspace(tdb.db, { id: 'ws_ai', isDemo: 0, name: 'AI Co' });

    const skipped = generateReportSnapshot(tdb.db, 'ws_ai', START, END, false);
    expect(skipped.aiStatus).toBe('skipped');
    expect(skipped.snapshot.ai_summary).toBeNull();

    const fallback = generateReportSnapshot(tdb.db, 'ws_ai', START, END, true);
    expect(fallback.aiStatus).toBe('fallback_no_quota');
    expect(fallback.snapshot.ai_summary).toBeNull();

    const generated = generateReportSnapshot(tdb.db, 'ws_ai', START, END, true, {
      aiSummary: 'Leads held steady while spend fell.',
    });
    expect(generated.aiStatus).toBe('generated');
    expect(generated.snapshot.ai_summary).toBe(
      'Leads held steady while spend fell.',
    );
    const row = getReportRow(tdb.db, generated.id);
    expect(row?.aiSummary).toBe('Leads held steady while spend fell.');
  });

  it('throws for an unknown workspace and an inverted period', () => {
    expect(() =>
      generateReportSnapshot(tdb.db, 'ws_missing', START, END, false),
    ).toThrow(WorkspaceNotFoundError);
    seedWorkspace(tdb.db, { id: 'ws_ok', isDemo: 0 });
    expect(() =>
      generateReportSnapshot(tdb.db, 'ws_ok', END, START, false),
    ).toThrow();
  });

  it('never rewrites an earlier snapshot when a later report is built', () => {
    seedWorkspace(tdb.db, { id: 'ws_imm', isDemo: 0, name: 'Immutable Co' });
    seedKpiFixture(tdb.db, 'ws_imm', 0);

    const first = generateReportSnapshot(tdb.db, 'ws_imm', START, END, false);
    const firstJson = getReportRow(tdb.db, first.id)?.snapshotJson;
    generateReportSnapshot(tdb.db, 'ws_imm', START, END, false, {
      aiSummary: 'Second report.',
    });
    expect(getReportRow(tdb.db, first.id)?.snapshotJson).toBe(firstJson);
  });

  it('readReportRow throws for unknown ids and corrupt snapshots', () => {
    expect(() => readReportRow(tdb.db, 'nope')).toThrow(ReportNotFoundError);
    expect(getReportRow(tdb.db, 'nope')).toBeNull();

    seedWorkspace(tdb.db, { id: 'ws_bad', isDemo: 0 });
    const generated = generateReportSnapshot(tdb.db, 'ws_bad', START, END, false);
    tdb.db.$client
      .prepare('UPDATE reports SET snapshot_json = ? WHERE id = ?')
      .run('this is not json', generated.id);
    expect(() => readReportRow(tdb.db, generated.id)).toThrow(
      InvalidReportSnapshotError,
    );
    expect(() =>
      parseReportSnapshot(null, generated.id),
    ).toThrow(InvalidReportSnapshotError);
  });
});
