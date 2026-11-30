import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DemoSeederError,
  DEMO_SEED_FILES,
  parseChannelCsv,
  resolveSeedsDir,
  seedDemoWorkspace,
} from '@dmad/core';
import {
  createTestDb,
  ensureFixtureOwner,
  FIXTURE_OWNER_ID,
  type TestDb,
} from '@dmad/test-utils';

const EXPECTED_DATA_ROWS: Record<string, number> = {
  'demo-ga4.csv': 90,
  'demo-google-ads.csv': 180,
  'demo-meta-ads.csv': 180,
  'demo-social.csv': 90,
  'demo-email.csv': 180,
  'demo-seo.csv': 90,
  'demo-crm-revenue.csv': 270,
};

const EXPECTED_METRIC_ROWS: Record<string, number> = {
  'demo-ga4.csv': 360,
  'demo-google-ads.csv': 720,
  'demo-meta-ads.csv': 1260,
  'demo-social.csv': 540,
  'demo-email.csv': 1080,
  'demo-seo.csv': 360,
  'demo-crm-revenue.csv': 810,
};

describe('seed files', () => {
  it('resolve to the repo seeds directory', () => {
    expect(resolveSeedsDir()).toBe(
      join(process.cwd(), 'seeds'),
    );
  });

  it('parse cleanly with the expected data-row counts', () => {
    for (const file of DEMO_SEED_FILES) {
      const text = readFileSync(join(process.cwd(), 'seeds', file.filename), 'utf8');
      const result = parseChannelCsv(file.channel, text);
      expect(result.rejected).toEqual([]);
      expect(result.rows).toHaveLength(EXPECTED_DATA_ROWS[file.filename]);
      const dates = result.rows.map((row) => row.metricDate);
      expect(Math.min(...dates.map((d) => Date.parse(d)))).toBe(
        Date.parse('2026-09-01'),
      );
      expect(Math.max(...dates.map((d) => Date.parse(d)))).toBe(
        Date.parse('2026-11-29'),
      );
    }
  });
});

describe('seedDemoWorkspace', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    ensureFixtureOwner(tdb.db);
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

  it('seeds a complete isolated demo workspace', () => {
    const result = seedDemoWorkspace(tdb.db, FIXTURE_OWNER_ID);

    expect(result.seeded).toBe(true);
    expect(result.dataMode).toBe('demo');
    expect(result.batchIds).toHaveLength(7);
    expect(result.dateMin).toBe('2026-09-01');
    expect(result.dateMax).toBe('2026-11-29');

    const workspace = tdb.db.$client
      .prepare(
        'SELECT slug, is_demo, currency, monthly_budget_cents, brand_primary_hex FROM workspaces WHERE id = ?',
      )
      .get(result.workspaceId) as {
      slug: string;
      is_demo: number;
      currency: string;
      monthly_budget_cents: number;
      brand_primary_hex: string;
    };
    expect(workspace.slug).toBe('demo-acme-bakes');
    expect(workspace.is_demo).toBe(1);
    expect(workspace.currency).toBe('USD');
    expect(workspace.monthly_budget_cents).toBe(200000);
    expect(workspace.brand_primary_hex).toBe('#E85D00');

    expect(count('data_sources', "WHERE source_type = 'demo'")).toBe(7);
    expect(count('import_batches')).toBe(7);
    expect(count('campaigns')).toBe(9);
    expect(count('daily_metrics')).toBe(5130);
    expect(count('daily_metrics', 'WHERE is_demo = 0')).toBe(0);
    expect(count('campaigns', 'WHERE is_demo = 0')).toBe(0);
    expect(count('goals')).toBe(2);
    expect(count('workspace_members', "WHERE role = 'owner'")).toBe(1);
    expect(count('activity_log', "WHERE action = 'demo.seed'")).toBe(7);

    for (const file of DEMO_SEED_FILES) {
      const batch = tdb.db.$client
        .prepare(
          'SELECT row_count FROM import_batches WHERE filename = ?',
        )
        .get(file.filename) as { row_count: number };
      expect(batch.row_count).toBe(EXPECTED_METRIC_ROWS[file.filename]);
    }
  });

  it('is idempotent: a second call writes nothing new', () => {
    const first = seedDemoWorkspace(tdb.db, FIXTURE_OWNER_ID);
    const second = seedDemoWorkspace(tdb.db, FIXTURE_OWNER_ID);
    expect(second.seeded).toBe(false);
    expect(second.workspaceId).toBe(first.workspaceId);
    expect(second.batchIds).toHaveLength(7);
    expect(count('daily_metrics')).toBe(5130);
    expect(count('import_batches')).toBe(7);
    expect(count('workspaces')).toBe(1);
  });

  it('throws for a missing owner without writing', () => {
    expect(() => seedDemoWorkspace(tdb.db, 'user_missing')).toThrow(
      DemoSeederError,
    );
    expect(count('workspaces')).toBe(0);
  });

  it('throws a DemoSeederError for a bad seeds directory', () => {
    expect(() =>
      seedDemoWorkspace(tdb.db, FIXTURE_OWNER_ID, {
        seedsDir: '/tmp/dmads-no-such-dir',
      }),
    ).toThrow(DemoSeederError);
    expect(count('workspaces')).toBe(0);
  });
});
