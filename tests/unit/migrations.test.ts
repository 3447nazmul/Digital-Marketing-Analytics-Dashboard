import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeDatabase,
  createDatabase,
  ensureIsolationTriggers,
  runMigrations,
  type AppDatabase,
} from '@dmad/core';
import { createTestDb, type TestDb } from '@dmad/test-utils';

const EXPECTED_TABLES = [
  'users',
  'workspaces',
  'workspace_members',
  'data_sources',
  'import_batches',
  'campaigns',
  'daily_metrics',
  'goals',
  'alerts',
  'recommendations',
  'reports',
  'webhook_subscriptions',
  'api_keys',
  'activity_log',
  'job_runs',
];

const EXPECTED_TRIGGERS = [
  'trg_daily_metrics_demo_isolation',
  'trg_daily_metrics_demo_isolation_update',
  'trg_campaigns_demo_isolation',
  'trg_campaigns_demo_isolation_update',
];

function listNames(
  db: AppDatabase,
  type: 'table' | 'trigger',
): string[] {
  const rows = db.$client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' ORDER BY name",
    )
    .all(type) as { name: string }[];
  return rows.map((row) => row.name);
}

describe('migrations', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('applies cleanly in under 2 seconds on a fresh database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dmad-migration-timing-'));
    const path = join(dir, 'timing.db');
    const db = createDatabase(path);
    try {
      const startedAt = performance.now();
      runMigrations(db);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs).toBeLessThan(2000);
      expect(listNames(db, 'table')).toEqual(
        expect.arrayContaining(EXPECTED_TABLES),
      );
    } finally {
      closeDatabase(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates all 15 plan tables', () => {
    const tables = listNames(tdb.db, 'table');
    expect(tables).toHaveLength(15);
    for (const table of EXPECTED_TABLES) {
      expect(tables).toContain(table);
    }
  });

  it('creates all 4 demo/real isolation triggers', () => {
    const triggers = listNames(tdb.db, 'trigger');
    expect(triggers).toEqual(expect.arrayContaining(EXPECTED_TRIGGERS));
    expect(triggers).toHaveLength(4);
  });

  it('is idempotent: re-running migrations keeps exactly 4 triggers', () => {
    runMigrations(tdb.db);
    runMigrations(tdb.db);
    expect(listNames(tdb.db, 'trigger')).toHaveLength(4);
    expect(listNames(tdb.db, 'table')).toHaveLength(15);
  });

  it('ensures triggers directly, without a migration run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dmad-triggers-only-'));
    const path = join(dir, 'triggers.db');
    const db = createDatabase(path);
    try {
      // No migrations: no tables yet, so trigger creation must fail loudly
      // rather than silently succeed — triggers reference real tables.
      expect(() => ensureIsolationTriggers(db)).toThrow();
    } finally {
      closeDatabase(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('schema carries the plan field names', () => {
    const workspaceColumns = tdb.db.$client
      .prepare('PRAGMA table_info(workspaces)')
      .all() as { name: string }[];
    const workspaceNames = workspaceColumns.map((c) => c.name);
    for (const column of [
      'id',
      'owner_id',
      'slug',
      'is_demo',
      'currency',
      'monthly_budget_cents',
      'ai_data_consent',
    ]) {
      expect(workspaceNames).toContain(column);
    }
    const metricColumns = tdb.db.$client
      .prepare('PRAGMA table_info(daily_metrics)')
      .all() as { name: string }[];
    const metricNames = metricColumns.map((c) => c.name);
    for (const column of [
      'workspace_id',
      'source_id',
      'batch_id',
      'metric_date',
      'metric_name',
      'metric_value',
      'metric_class',
      'is_demo',
    ]) {
      expect(metricNames).toContain(column);
    }
  });
});
