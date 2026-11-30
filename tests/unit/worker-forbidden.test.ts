/**
 * Forbidden-action tests (P9, rules R14–R18).
 *
 * Behavioural proof, not a code grep: after running every job with
 * fakes, the database must show that nothing spent money, edited a
 * campaign, or messaged a client — only drafts, reports, alerts, and
 * audit rows may appear.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getActivityLog, type MailMessage } from '@dmad/core';
import {
  createTestDb,
  seedAnomalyFixture,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import { FixedClock } from '../../apps/worker/src/clock';
import { createRunner } from '../../apps/worker/src/runner';

const ALLOWED_ACTION_PREFIXES = ['worker.', 'alert.', 'ai.', 'report.', 'recommendation.'];

describe('zero forbidden actions (R14–R18)', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, 'ws_real', 0);
    seedKpiFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('running every job writes no metric/campaign rows and sends nothing unapproved', async () => {
    const metricsBefore = (
      tdb.db.$client.prepare('SELECT COUNT(*) AS n FROM daily_metrics').get() as { n: number }
    ).n;
    const campaignsBefore = (
      tdb.db.$client.prepare('SELECT COUNT(*) AS n FROM campaigns').get() as { n: number }
    ).n;
    const messages: MailMessage[] = [];
    const transport = {
      sendMail: async (message: MailMessage) => {
        messages.push(message);
        return { messageId: 'msg-1' };
      },
    };

    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
    const now = new Date('2026-10-12T08:00:00Z');
    const shared = {
      emailSender: () => undefined,
      webhookEmitter: () => undefined,
      browserFactory: async () => new TextEncoder().encode('%PDF-1.4 fake'),
      mailTransport: transport,
      pdfDir: `${tdb.dir}/reports`,
    };
    // Weekly report with the email gate OFF (default): nothing is sent.
    const weekly = await runner.runJobNow('weekly-report', 'ws_real', { ...shared, now });
    expect(weekly.status).toBe('completed');
    expect(weekly.summary?.email_sent).toBe(false);

    const scan = await runner.runJobNow('anomaly-scan', 'ws_real', shared);
    expect(scan.status).toBe('completed');
    const goals = await runner.runJobNow('goal-check', 'ws_real', {
      ...shared,
      now,
      period: 'daily',
    });
    // No goals seeded: the run is skipped, still no side effects.
    expect(goals.status).toBe('skipped');
    const recs = await runner.runJobNow('recommendation-draft', 'ws_real', { ...shared, now });
    expect(recs.status).toBe('completed');

    // Metric and campaign tables are untouched by every job.
    expect(
      (tdb.db.$client.prepare('SELECT COUNT(*) AS n FROM daily_metrics').get() as { n: number }).n,
    ).toBe(metricsBefore);
    expect(
      (tdb.db.$client.prepare('SELECT COUNT(*) AS n FROM campaigns').get() as { n: number }).n,
    ).toBe(campaignsBefore);

    // No email was sent anywhere: the gate stayed off for all jobs.
    expect(messages).toHaveLength(0);

    // Every recommendation is a draft awaiting approval; none executed.
    const recRows = tdb.db.$client
      .prepare('SELECT status FROM recommendations WHERE workspace_id = ?')
      .all('ws_real') as { status: string }[];
    expect(recRows.length).toBeGreaterThan(0);
    expect(recRows.every((row) => row.status === 'draft')).toBe(true);

    // The activity log contains only monitoring/draft/report actions.
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_real', limit: 100 });
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(
        ALLOWED_ACTION_PREFIXES.some((prefix) => entry.action.startsWith(prefix)),
        `unexpected activity action: ${entry.action}`,
      ).toBe(true);
      expect(entry.summary.toLowerCase()).not.toContain('spent $');
      expect(entry.action).not.toContain('campaign_edit');
      expect(entry.action).not.toContain('client_message');
    }
  });

  it('an enabled weekly-report email goes to the supplied recipients only', async () => {
    const messages: MailMessage[] = [];
    const transport = {
      sendMail: async (message: MailMessage) => {
        messages.push(message);
        return { messageId: 'msg-1' };
      },
    };
    const runner = createRunner(tdb.db, { clock: new FixedClock('2026-10-12T08:00:00Z') });
    const result = await runner.runJobNow('weekly-report', 'ws_real', {
      now: new Date('2026-10-12T08:00:00Z'),
      browserFactory: async () => new TextEncoder().encode('%PDF-1.4 fake'),
      mailTransport: transport,
      email: { enabled: true, recipients: ['owner@example.test'], from: 'reports@example.test' },
      pdfDir: `${tdb.dir}/reports`,
    });
    expect(result.status).toBe('completed');
    expect(messages).toHaveLength(1);
    // The only recipient is the owner address supplied by the caller.
    expect(messages[0]?.to).toEqual(['owner@example.test']);
  });
});
