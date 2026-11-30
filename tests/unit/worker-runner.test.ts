/**
 * Runner tests (P9): lock claims, idempotency, retries with backoff,
 * stale-lock reclamation, skip paths, and activity logging (R17).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getActivityLog } from '@dmad/core';
import {
  createTestDb,
  seedAnomalyFixture,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import { FixedClock } from '../../apps/worker/src/clock';
import { createRunner } from '../../apps/worker/src/runner';

const FIXTURE_NOW = new Date('2026-10-10T12:00:00Z');

function jobRunRow(tdb: TestDb, lockKey: string) {
  return tdb.db.$client
    .prepare('SELECT * FROM job_runs WHERE lock_key = ?')
    .get(lockKey) as
    | {
        status: string | null;
        attempt: number | null;
        next_retry_at: string | null;
        error_message: string | null;
      }
    | undefined;
}

function insertJobRun(
  tdb: TestDb,
  values: {
    lockKey: string;
    status: string;
    attempt: number;
    startedAt: string;
    nextRetryAt?: string | null;
  },
): void {
  tdb.db.$client
    .prepare(
      'INSERT INTO job_runs (id, job_name, workspace_id, lock_key, status, attempt, started_at, next_retry_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      randomUUID(),
      'weekly-report',
      'ws_real',
      values.lockKey,
      values.status,
      values.attempt,
      values.startedAt,
      values.nextRetryAt ?? null,
    );
}

describe('runner — claims and idempotency', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('runs an anomaly scan and marks the window completed', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const runner = createRunner(tdb.db, { clock });
    const result = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(result.status).toBe('completed');
    expect(result.attempt).toBe(1);
    expect(result.summary?.anomalies_found).toBe(2);
    expect(result.summary?.alerts_created).toBe(2);
    const row = jobRunRow(tdb, result.lockKey);
    expect(row?.status).toBe('completed');
    expect(row?.attempt).toBe(1);
  });

  it('skips a re-run of the same window as already_completed', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const runner = createRunner(tdb.db, { clock });
    const first = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(first.status).toBe('completed');
    const second = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(second.status).toBe('skipped');
    expect(second.skipReason).toBe('already_completed');
    expect(second.lockKey).toBe(first.lockKey);
  });

  it('skips when a live lock row already exists (concurrent run)', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    insertJobRun(tdb, {
      lockKey: 'anomaly-scan:ws_real:2026-10-29',
      status: 'running',
      attempt: 1,
      startedAt: FIXTURE_NOW.toISOString(),
    });
    const runner = createRunner(tdb.db, { clock });
    const result = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('already_running');
    // No alerts were created by the skipped run.
    const alerts = tdb.db.$client
      .prepare('SELECT COUNT(*) AS n FROM alerts')
      .get() as { n: number };
    expect(alerts.n).toBe(0);
  });

  it('reclaims a stale running lock and runs the job', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    insertJobRun(tdb, {
      lockKey: 'anomaly-scan:ws_real:2026-10-29',
      status: 'running',
      attempt: 1,
      startedAt: new Date('2026-10-10T09:00:00Z').toISOString(), // 3h stale
    });
    const runner = createRunner(tdb.db, { clock, staleLockMinutes: 60 });
    const result = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(result.status).toBe('completed');
    expect(result.attempt).toBe(2);
  });

  it('reports workspace_not_found without writing rows', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const runner = createRunner(tdb.db, { clock });
    const result = await runner.runJobNow('anomaly-scan', 'ws_missing');
    expect(result.status).toBe('failed');
    expect(result.skipReason).toBe('workspace_not_found');
    const rows = tdb.db.$client
      .prepare('SELECT COUNT(*) AS n FROM job_runs')
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it('logs every run outcome to the activity log (R17)', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const runner = createRunner(tdb.db, { clock });
    await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_real', limit: 100 });
    const actions = entries.map((entry) => entry.action);
    expect(actions).toContain('worker.job_started');
    expect(actions).toContain('worker.job_completed');
    expect(actions).toContain('worker.job_skipped');
    expect(actions).toContain('alert.created');
    expect(entries.every((entry) => entry.actorType === 'autonomous_worker' || entry.action === 'alert.created')).toBe(true);
  });
});

describe('runner — retries with backoff', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('fails, waits for the backoff, then succeeds on retry', async () => {
    const clock = new FixedClock('2026-10-12T08:00:00Z'); // Monday
    const runner = createRunner(tdb.db, { clock });
    const failingFactory = async (): Promise<Uint8Array> => {
      throw new Error('chromium unavailable');
    };
    const failed = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: failingFactory,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(failed.status).toBe('failed');
    expect(failed.attempt).toBe(1);
    expect(failed.error).toContain('chromium unavailable');
    const row = jobRunRow(tdb, failed.lockKey);
    expect(row?.status).toBe('failed');
    expect(row?.next_retry_at).toBe('2026-10-12T08:05:00.000Z');

    // 4 minutes later: still inside the backoff.
    clock.advance(4 * 60_000);
    const early = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: failingFactory,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(early.status).toBe('skipped');
    expect(early.skipReason).toBe('awaiting_retry');

    // 2 more minutes: backoff elapsed, retry runs and completes.
    clock.advance(2 * 60_000);
    const retried = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: async () => new TextEncoder().encode('%PDF-1.4 fake'),
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(retried.status).toBe('completed');
    expect(retried.attempt).toBe(2);
    expect(jobRunRow(tdb, retried.lockKey)?.status).toBe('completed');
  });

  it('stops retrying after the attempt budget is exhausted', async () => {
    const clock = new FixedClock('2026-10-12T08:00:00Z');
    const runner = createRunner(tdb.db, { clock, maxAttempts: 2 });
    const failingFactory = async (): Promise<Uint8Array> => {
      throw new Error('chromium unavailable');
    };
    const first = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: failingFactory,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(first.status).toBe('failed');
    clock.advance(6 * 60_000);
    const second = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: failingFactory,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(second.status).toBe('failed');
    expect(second.attempt).toBe(2);
    expect(jobRunRow(tdb, second.lockKey)?.next_retry_at).toBeNull();
    clock.advance(61 * 60_000);
    const third = await runner.runJobNow('weekly-report', 'ws_real', {
      now: clock.now(),
      browserFactory: failingFactory,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(third.status).toBe('skipped');
    expect(third.skipReason).toBe('retries_exhausted');
  });
});

describe('runner — goal-check skip', () => {
  it('skips goal-check when the workspace has no goals of the period', async () => {
    const tdb = createTestDb();
    try {
      seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
      seedKpiFixture(tdb.db, 'ws_real', 0);
      const clock = new FixedClock(FIXTURE_NOW);
      const runner = createRunner(tdb.db, { clock });
      const result = await runner.runJobNow('goal-check', 'ws_real', {
        emailSender: () => undefined,
        webhookEmitter: () => undefined,
      });
      expect(result.status).toBe('skipped');
      expect(result.skipReason).toBe('no_matching_goals');
      const rows = tdb.db.$client
        .prepare('SELECT COUNT(*) AS n FROM job_runs')
        .get() as { n: number };
      expect(rows.n).toBe(0);
      const entries = getActivityLog(tdb.db, { workspaceId: 'ws_real', limit: 10 });
      expect(entries.some((entry) => entry.action === 'worker.job_skipped')).toBe(true);
    } finally {
      tdb.cleanup();
    }
  });
});
