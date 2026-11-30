/**
 * Job tests (P9): all four jobs against fixture data with injected
 * fakes, demo/real isolation (R6), and the weekly-report email gate (R16).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getReportRow,
  goals,
  readReportRow,
  type AlertEmailMessage,
  type MailMessage,
} from '@dmad/core';
import {
  createTestDb,
  seedAnomalyFixture,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import { FixedClock } from '../../apps/worker/src/clock';
import { createRunner } from '../../apps/worker/src/runner';

const FAKE_PDF = (): Promise<Uint8Array> =>
  Promise.resolve(new TextEncoder().encode('%PDF-1.4 fake report bytes'));

function addGoal(
  db: TestDb['db'],
  workspaceId: string,
  input: {
    kpiKey: string;
    operator: 'lte' | 'gte';
    targetValue: number;
    period: string;
  },
): void {
  db.insert(goals)
    .values({
      id: `goal_${input.period}_${input.kpiKey}`,
      workspaceId,
      channel: null,
      kpiKey: input.kpiKey,
      operator: input.operator,
      targetValue: input.targetValue,
      period: input.period,
      active: 1,
    })
    .run();
}

function countRows(tdb: TestDb, table: string, workspaceId?: string): number {
  const row = (
    workspaceId === undefined
      ? tdb.db.$client.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
      : tdb.db.$client
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`)
          .get(workspaceId)
  ) as { n: number };
  return row.n;
}

describe('anomaly-scan job', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('flags the fixture spike and persists alerts with notifications', async () => {
    const emails: AlertEmailMessage[] = [];
    const webhookEvents: string[] = [];
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-10T12:00:00Z') });
    const result = await runner.runJobNow('anomaly-scan', 'ws_real', {
      emailSender: (message) => {
        emails.push(message);
      },
      webhookEmitter: (_db, _ws, event) => {
        webhookEvents.push(event);
      },
    });
    expect(result.status).toBe('completed');
    expect(result.summary?.anomalies_found).toBe(2);
    expect(result.summary?.alerts_created).toBe(2);
    expect(countRows(tdb, 'alerts', 'ws_real')).toBe(2);
    // Owner email + both webhook events per created alert.
    expect(emails).toHaveLength(2);
    expect(emails[0]?.to).toBe('owner@example.test');
    expect(webhookEvents).toContain('anomaly.detected');
    expect(webhookEvents).toContain('alert.created');
  });

  it('finds nothing on a flat baseline', async () => {
    const flat = createTestDb();
    try {
      seedWorkspace(flat.db, { id: 'ws_flat', isDemo: 0 });
      // 10 flat days: same spend, same leads — no deviation, no flags.
      seedKpiFixture(flat.db, 'ws_flat', 0);
      const runner = createRunner(flat.db, { clock: new FixedClock('2026-10-10T12:00:00Z') });
      const result = await runner.runJobNow('anomaly-scan', 'ws_flat', {
        emailSender: () => undefined,
        webhookEmitter: () => undefined,
      });
      expect(result.status).toBe('completed');
      expect(result.summary?.anomalies_found).toBe(0);
      expect(result.summary?.alerts_created).toBe(0);
    } finally {
      flat.cleanup();
    }
  });
});

describe('goal-check job', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, 'ws_real', 0);
    addGoal(tdb.db, 'ws_real', {
      kpiKey: 'cpl',
      operator: 'lte',
      targetValue: 2000,
      period: 'daily',
    });
    addGoal(tdb.db, 'ws_real', {
      kpiKey: 'cpl',
      operator: 'lte',
      targetValue: 2000,
      period: 'weekly',
    });
    addGoal(tdb.db, 'ws_real', {
      kpiKey: 'cpl',
      operator: 'lte',
      targetValue: 2000,
      period: 'monthly',
    });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('breaches the daily goal on the fixture day (CPL 2500 > 2000)', async () => {
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-10T12:00:00Z') });
    const result = await runner.runJobNow('goal-check', 'ws_real', {
      now: new Date('2026-10-10T12:00:00Z'),
      period: 'daily',
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(result.status).toBe('completed');
    expect(result.summary?.goals_evaluated).toBe(3);
    expect(result.summary?.alerts_created).toBe(1);
    expect(countRows(tdb, 'alerts', 'ws_real')).toBe(1);
  });

  it('evaluates the weekly window on its own cadence without duplicating', async () => {
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-10T12:00:00Z') });
    const first = await runner.runJobNow('goal-check', 'ws_real', {
      now: new Date('2026-10-10T12:00:00Z'),
      period: 'weekly',
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(first.status).toBe('completed');
    expect(first.summary?.alerts_created).toBe(1);
    // Same window again: the lock row is completed, no duplicate alert.
    const second = await runner.runJobNow('goal-check', 'ws_real', {
      now: new Date('2026-10-10T12:00:00Z'),
      period: 'weekly',
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
    });
    expect(second.status).toBe('skipped');
    expect(countRows(tdb, 'alerts', 'ws_real')).toBe(1);
  });

  it('stays silent when the goal holds', async () => {
    const quiet = createTestDb();
    try {
      seedWorkspace(quiet.db, { id: 'ws_quiet', isDemo: 0 });
      seedKpiFixture(quiet.db, 'ws_quiet', 0);
      addGoal(quiet.db, 'ws_quiet', {
        kpiKey: 'cpl',
        operator: 'lte',
        targetValue: 3000,
        period: 'daily',
      });
      const runner = createRunner(quiet.db, { clock: new FixedClock('2026-10-10T12:00:00Z') });
      const result = await runner.runJobNow('goal-check', 'ws_quiet', {
        now: new Date('2026-10-10T12:00:00Z'),
        period: 'daily',
        emailSender: () => undefined,
        webhookEmitter: () => undefined,
      });
      expect(result.status).toBe('completed');
      expect(result.summary?.alerts_created).toBe(0);
      expect(countRows(quiet, 'alerts', 'ws_quiet')).toBe(0);
    } finally {
      quiet.cleanup();
    }
  });
});

describe('weekly-report job', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('builds a snapshot + PDF and skips email when the gate is off (R16)', async () => {
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
    const result = await runner.runJobNow('weekly-report', 'ws_real', {
      now: new Date('2026-10-12T08:00:00Z'),
      browserFactory: FAKE_PDF,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(result.status).toBe('completed');
    expect(result.summary?.snapshot_created).toBe(true);
    expect(result.summary?.email_sent).toBe(false);
    expect(result.summary?.email_skipped_reason).toBe('email_not_enabled');
    expect(result.summary?.ai_status).toBe('skipped');
    const reportId = result.summary?.report_id as string;
    const { snapshot } = readReportRow(tdb.db, reportId);
    expect(snapshot.period_start).toBe('2026-10-05');
    expect(snapshot.period_end).toBe('2026-10-11');
    expect(snapshot.data_mode).toBe('real');
    expect(snapshot.ai_status).toBe('skipped');
    expect(snapshot.ai_summary).toBeNull();
    expect(getReportRow(tdb.db, reportId)?.pdfPath).toContain('.pdf');
  });

  it('stores a genuinely generated AI summary as generated', async () => {
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
    const fakeGemini = {
      model: 'fake',
      configured: true,
      generateText: async () => ({
        status: 'generated' as const,
        text: 'Fake weekly narrative.',
        inputTokens: 10,
        outputTokens: 5,
        truncatedInput: false,
      }),
    };
    // Consent on so the AI call is allowed (R23).
    tdb.db.$client
      .prepare('UPDATE workspaces SET ai_data_consent = 1 WHERE id = ?')
      .run('ws_real');
    const result = await runner.runJobNow('weekly-report', 'ws_real', {
      now: new Date('2026-10-12T08:00:00Z'),
      gemini: fakeGemini,
      browserFactory: FAKE_PDF,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(result.status).toBe('completed');
    const { snapshot } = readReportRow(tdb.db, result.summary?.report_id as string);
    expect(snapshot.ai_status).toBe('generated');
    expect(snapshot.ai_summary).toBe('Fake weekly narrative.');
  });

  it('emails exactly once when enabled, and never resends on retry', async () => {
    const messages: MailMessage[] = [];
    const transport = {
      sendMail: async (message: MailMessage) => {
        messages.push(message);
        return { messageId: 'msg-1' };
      },
    };
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
    const email = {
      enabled: true,
      recipients: ['owner@example.test'],
      from: 'reports@example.test',
    };
    const first = await runner.runJobNow('weekly-report', 'ws_real', {
      now: new Date('2026-10-12T08:00:00Z'),
      browserFactory: FAKE_PDF,
      mailTransport: transport,
      email,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(first.status).toBe('completed');
    expect(first.summary?.email_sent).toBe(true);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.to).toEqual(['owner@example.test']);
    expect(messages[0]?.attachments).toHaveLength(1);
    expect(messages[0]?.attachments[0]?.contentType).toBe('application/pdf');

    // Simulate a retry after the lock row is lost: the report is reused
    // and the resend guard skips the second email.
    tdb.db.$client.prepare('DELETE FROM job_runs').run();
    const second = await runner.runJobNow('weekly-report', 'ws_real', {
      now: new Date('2026-10-12T08:00:00Z'),
      browserFactory: FAKE_PDF,
      mailTransport: transport,
      email,
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(second.status).toBe('completed');
    expect(second.summary?.snapshot_created).toBe(false);
    expect(second.summary?.report_id).toBe(first.summary?.report_id);
    expect(second.summary?.email_skipped_reason).toBe('already_sent');
    expect(messages).toHaveLength(1);
    expect(countRows(tdb, 'reports', 'ws_real')).toBe(1);
  });
});

describe('recommendation-draft job', () => {
  it('drafts recommendations that all require owner approval', async () => {
    const tdb = createTestDb();
    try {
      seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
      seedKpiFixture(tdb.db, 'ws_real', 0);
      const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-10T07:00:00Z') });
      const result = await runner.runJobNow('recommendation-draft', 'ws_real', {
        now: new Date('2026-10-10T07:00:00Z'),
      });
      expect(result.status).toBe('completed');
      expect(result.summary?.all_require_owner_approval).toBe(true);
      expect(result.summary?.all_drafts).toBe(true);
      const rows = tdb.db.$client
        .prepare("SELECT status FROM recommendations WHERE workspace_id = ?")
        .all('ws_real') as { status: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.status === 'draft')).toBe(true);
    } finally {
      tdb.cleanup();
    }
  });

  it('completes with zero drafts and an explicit reason when empty', async () => {
    const tdb = createTestDb();
    try {
      seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0 });
      const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-10T07:00:00Z') });
      const result = await runner.runJobNow('recommendation-draft', 'ws_empty', {
        now: new Date('2026-10-10T07:00:00Z'),
      });
      expect(result.status).toBe('completed');
      expect(result.summary?.recommendations_drafted).toBe(0);
      expect(result.summary?.reason).toBe('no_data');
    } finally {
      tdb.cleanup();
    }
  });
});

describe('demo/real isolation (R6)', () => {
  it('jobs never mix demo and real workspaces', async () => {
    const tdb = createTestDb();
    try {
      seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
      seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
      seedAnomalyFixture(tdb.db, 'ws_real', 0);
      seedAnomalyFixture(tdb.db, 'ws_demo', 1);
      const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
      const runOpts = {
        emailSender: () => undefined,
        webhookEmitter: () => undefined,
        browserFactory: FAKE_PDF,
        pdfDir: `${tdb.dir}/reports`,
      };
      const realScan = await runner.runJobNow('anomaly-scan', 'ws_real', runOpts);
      const demoScan = await runner.runJobNow('anomaly-scan', 'ws_demo', runOpts);
      expect(realScan.summary?.data_mode).toBe('real');
      expect(demoScan.summary?.data_mode).toBe('demo');
      expect(countRows(tdb, 'alerts', 'ws_real')).toBe(2);
      expect(countRows(tdb, 'alerts', 'ws_demo')).toBe(2);

      const demoReport = await runner.runJobNow('weekly-report', 'ws_demo', {
        ...runOpts,
        now: new Date('2026-10-12T08:00:00Z'),
      });
      expect(demoReport.status).toBe('completed');
      const { snapshot } = readReportRow(tdb.db, demoReport.summary?.report_id as string);
      expect(snapshot.data_mode).toBe('demo');
      expect(countRows(tdb, 'reports', 'ws_real')).toBe(0);
    } finally {
      tdb.cleanup();
    }
  });
});
