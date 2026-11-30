import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CsvFileError,
  CsvImportRejectedError,
  ingestCsv,
  ingestManualEntry,
  ManualEntryValidationError,
  WorkspaceNotFoundError,
} from '@dmad/core';
import {
  createTestDb,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const META_CSV = [
  'date,campaign,spend,impressions,results',
  '2026-10-01,Autumn Lead Drive,35.20,1840,4',
  '2026-10-02,Autumn Lead Drive,28.75,1520,3',
  '2026-10-03,Retargeting - Visitors,41.10,2010,5',
  '',
].join('\n');

describe('ingestCsv', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function count(table: string, where = ''): number {
    const row = tdb.db.$client
      .prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`)
      .get() as { n: number };
    return row.n;
  }

  function setupWorkspace(isDemo: 0 | 1, id: string) {
    return seedWorkspace(tdb.db, { id, isDemo, name: id });
  }

  it('writes source, batch, campaigns, and metrics with full provenance', () => {
    const ws = setupWorkspace(0, 'ws_real');
    const buffer = Buffer.from(META_CSV, 'utf8');
    const result = ingestCsv(
      tdb.db,
      ws.id,
      'meta_ads',
      buffer,
      'oct-meta.csv',
      'user_owner',
    );

    expect(result.rows_inserted).toBe(9);
    expect(result.rows_rejected).toBe(0);
    expect(result.date_min).toBe('2026-10-01');
    expect(result.date_max).toBe('2026-10-03');
    expect(result.data_mode).toBe('real');
    expect(result.rejected).toEqual([]);

    const batch = tdb.db.$client
      .prepare(
        'SELECT row_count, filename, checksum_sha256, imported_by FROM import_batches WHERE id = ?',
      )
      .get(result.batch_id) as {
      row_count: number;
      filename: string;
      checksum_sha256: string;
      imported_by: string;
    };
    expect(batch.row_count).toBe(9);
    expect(batch.filename).toBe('oct-meta.csv');
    expect(batch.checksum_sha256).toBe(
      createHash('sha256').update(buffer).digest('hex'),
    );
    expect(batch.imported_by).toBe('user_owner');

    expect(count('daily_metrics')).toBe(9);
    expect(count('daily_metrics', 'WHERE is_demo = 1')).toBe(0);
    expect(count('daily_metrics', `WHERE batch_id = '${result.batch_id}'`)).toBe(9);
    expect(count('campaigns')).toBe(2);
    const campaign = tdb.db.$client
      .prepare(
        'SELECT name, first_seen_at, last_seen_at FROM campaigns WHERE name = ?',
      )
      .get('Autumn Lead Drive') as {
      name: string;
      first_seen_at: string;
      last_seen_at: string;
    };
    expect(campaign.first_seen_at).toBe('2026-10-01');
    expect(campaign.last_seen_at).toBe('2026-10-02');

    const spend = tdb.db.$client
      .prepare(
        "SELECT metric_value FROM daily_metrics WHERE metric_name = 'spend_cents' ORDER BY metric_date",
      )
      .all() as { metric_value: number }[];
    expect(spend.map((row) => row.metric_value)).toEqual([3520, 2875, 4110]);

    const source = tdb.db.$client
      .prepare(
        'SELECT source_type, label, status FROM data_sources',
      )
      .get() as { source_type: string; label: string; status: string };
    expect(source).toEqual({
      source_type: 'csv',
      label: 'oct-meta.csv',
      status: 'active',
    });

    expect(count('activity_log', "WHERE action = 'csv.import'")).toBe(1);
  });

  it('tags demo workspace rows is_demo=1 and data_mode demo', () => {
    const ws = setupWorkspace(1, 'ws_demo');
    const result = ingestCsv(
      tdb.db,
      ws.id,
      'meta_ads',
      META_CSV,
      'demo.csv',
      'user_owner',
    );
    expect(result.data_mode).toBe('demo');
    expect(count('daily_metrics', 'WHERE is_demo = 1')).toBe(9);
    expect(count('campaigns', 'WHERE is_demo = 1')).toBe(2);
  });

  it('imports good lines and reports bad lines with exact numbers', () => {
    const ws = setupWorkspace(0, 'ws_real');
    const csv = [
      'date,spend,impressions',
      '2026-10-01,10,100',
      '2026-13-40,20,200',
      '2026-10-03,-5,300',
      '2026-10-04,12,120',
    ].join('\n');
    const result = ingestCsv(tdb.db, ws.id, 'meta_ads', csv, 'mixed.csv', 'user_owner');

    expect(result.rows_inserted).toBe(4);
    expect(result.rows_rejected).toBe(2);
    expect(result.rejected.map((error) => error.lineNumber)).toEqual([3, 4]);
    expect(count('daily_metrics')).toBe(4);
    expect(count('daily_metrics', "WHERE metric_date = '2026-13-40'")).toBe(0);
    expect(count('daily_metrics', "WHERE metric_date = '2026-10-03'")).toBe(0);
    expect(count('import_batches')).toBe(1);
  });

  it('rejects an all-bad file with zero partial writes', () => {
    const ws = setupWorkspace(0, 'ws_real');
    const csv = 'date,spend\n2026-13-40,10\n2026-10-02,-5\n';
    expect(() =>
      ingestCsv(tdb.db, ws.id, 'meta_ads', csv, 'bad.csv', 'user_owner'),
    ).toThrow(CsvImportRejectedError);
    expect(count('daily_metrics')).toBe(0);
    expect(count('import_batches')).toBe(0);
    expect(count('data_sources')).toBe(0);
    expect(count('campaigns')).toBe(0);
  });

  it('rejects a structurally bad file with zero writes', () => {
    const ws = setupWorkspace(0, 'ws_real');
    expect(() =>
      ingestCsv(tdb.db, ws.id, 'meta_ads', 'spend\n10\n', 'nodate.csv', 'user_owner'),
    ).toThrow(CsvFileError);
    expect(count('daily_metrics')).toBe(0);
    expect(count('import_batches')).toBe(0);
    expect(count('data_sources')).toBe(0);
  });

  it('throws for an unknown workspace before parsing', () => {
    expect(() =>
      ingestCsv(tdb.db, 'ws_missing', 'meta_ads', META_CSV, 'x.csv', 'user_owner'),
    ).toThrow(WorkspaceNotFoundError);
  });

  it('creates a second batch on re-import (no dedupe in v1)', () => {
    const ws = setupWorkspace(0, 'ws_real');
    const first = ingestCsv(tdb.db, ws.id, 'meta_ads', META_CSV, 'same.csv', 'user_owner');
    const second = ingestCsv(tdb.db, ws.id, 'meta_ads', META_CSV, 'same.csv', 'user_owner');
    expect(second.batch_id).not.toBe(first.batch_id);
    expect(count('import_batches')).toBe(2);
    expect(count('data_sources')).toBe(1);
    expect(count('daily_metrics')).toBe(18);
  });
});

describe('ingestManualEntry', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function count(table: string, where = ''): number {
    const row = tdb.db.$client
      .prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`)
      .get() as { n: number };
    return row.n;
  }

  it('records manual metrics with batch provenance', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, name: 'Real' });
    const result = ingestManualEntry(
      tdb.db,
      ws.id,
      {
        channel: 'crm_revenue',
        metric_date: '2026-10-31',
        metrics: [
          { metric_name: 'leads', metric_value: 4, unit: 'count' },
          { metric_name: 'new_customers', metric_value: 1, unit: 'count' },
          { metric_name: 'revenue_cents', metric_value: 120000, unit: 'currency_cents' },
        ],
      },
      'user_owner',
    );
    expect(result.rows_inserted).toBe(3);
    expect(result.rows_rejected).toBe(0);
    expect(result.date_min).toBe('2026-10-31');
    expect(result.data_mode).toBe('real');
    expect(count('daily_metrics')).toBe(3);
    const batch = tdb.db.$client
      .prepare('SELECT filename, row_count FROM import_batches')
      .get() as { filename: string | null; row_count: number };
    expect(batch.filename).toBeNull();
    expect(batch.row_count).toBe(3);
    const source = tdb.db.$client
      .prepare('SELECT source_type, label FROM data_sources')
      .get() as { source_type: string; label: string };
    expect(source).toEqual({ source_type: 'manual', label: 'manual entry' });
    expect(count('activity_log', "WHERE action = 'manual.import'")).toBe(1);
  });

  it('classifies unknown metric names as diagnostic and keeps the unit', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, name: 'Real' });
    ingestManualEntry(
      tdb.db,
      ws.id,
      {
        channel: 'ga4',
        metric_date: '2026-10-31',
        metrics: [{ metric_name: 'custom_score', metric_value: 7, unit: 'count' }],
      },
      'user_owner',
    );
    const row = tdb.db.$client
      .prepare('SELECT metric_class, unit FROM daily_metrics')
      .get() as { metric_class: string; unit: string };
    expect(row).toEqual({ metric_class: 'diagnostic', unit: 'count' });
  });

  it('rejects unit mismatches, negatives, and fractional cents without writing', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, name: 'Real' });
    const cases = [
      [{ metric_name: 'spend_cents', metric_value: 100, unit: 'count' as const }],
      [{ metric_name: 'leads', metric_value: -1, unit: 'count' as const }],
      [{ metric_name: 'revenue_cents', metric_value: 10.5, unit: 'currency_cents' as const }],
    ];
    for (const metrics of cases) {
      expect(() =>
        ingestManualEntry(
          tdb.db,
          ws.id,
          { channel: 'crm_revenue', metric_date: '2026-10-31', metrics },
          'user_owner',
        ),
      ).toThrow(ManualEntryValidationError);
    }
    expect(count('daily_metrics')).toBe(0);
    expect(count('import_batches')).toBe(0);
  });

  it('links metrics to an existing campaign and rejects foreign ones', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, name: 'Real' });
    const other = seedWorkspace(tdb.db, { id: 'ws_other', isDemo: 0, name: 'Other' });
    ingestCsv(tdb.db, ws.id, 'meta_ads', META_CSV, 'm.csv', 'user_owner');
    const campaign = tdb.db.$client
      .prepare('SELECT id FROM campaigns WHERE name = ?')
      .get('Autumn Lead Drive') as { id: string };
    const result = ingestManualEntry(
      tdb.db,
      ws.id,
      {
        channel: 'meta_ads',
        metric_date: '2026-10-04',
        metrics: [{ metric_name: 'spend_cents', metric_value: 5000, unit: 'currency_cents' }],
        campaign_id: campaign.id,
      },
      'user_owner',
    );
    expect(result.rows_inserted).toBe(1);
    const linked = tdb.db.$client
      .prepare('SELECT campaign_id FROM daily_metrics WHERE metric_date = ?')
      .get('2026-10-04') as { campaign_id: string };
    expect(linked.campaign_id).toBe(campaign.id);

    expect(() =>
      ingestManualEntry(
        tdb.db,
        ws.id,
        {
          channel: 'meta_ads',
          metric_date: '2026-10-04',
          metrics: [{ metric_name: 'spend_cents', metric_value: 1, unit: 'currency_cents' }],
          campaign_id: 'campaign_missing',
        },
        'user_owner',
      ),
    ).toThrow(/does not exist/);

    ingestCsv(tdb.db, other.id, 'meta_ads', META_CSV, 'm.csv', 'user_owner');
    const foreign = tdb.db.$client
      .prepare('SELECT id FROM campaigns WHERE workspace_id = ?')
      .get(other.id) as { id: string };
    expect(() =>
      ingestManualEntry(
        tdb.db,
        ws.id,
        {
          channel: 'meta_ads',
          metric_date: '2026-10-04',
          metrics: [{ metric_name: 'spend_cents', metric_value: 1, unit: 'currency_cents' }],
          campaign_id: foreign.id,
        },
        'user_owner',
      ),
    ).toThrow(/different workspace/);
  });

  it('rejects an invalid calendar date via the frozen schema', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, name: 'Real' });
    expect(() =>
      ingestManualEntry(
        tdb.db,
        ws.id,
        {
          channel: 'crm_revenue',
          metric_date: '2026-02-30',
          metrics: [{ metric_name: 'leads', metric_value: 1, unit: 'count' }],
        },
        'user_owner',
      ),
    ).toThrow();
    expect(count('daily_metrics')).toBe(0);
  });
});
