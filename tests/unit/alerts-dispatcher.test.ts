import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createAlert,
  detectAnomalies,
  getActivityLog,
  persistAnomalyAlerts,
} from '@dmad/core';
import {
  createTestDb,
  seedAnomalyFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

describe('Alert dispatcher — persistence and dedup', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  const input = (workspaceId: string) => ({
    workspaceId,
    type: 'goal_breach' as const,
    severity: 'warning' as const,
    channel: null,
    kpiKey: 'cpl' as const,
    title: 'Goal breached: Cost per lead above 2000',
    explanation: 'Cost per lead was 2500 over the range.',
    observedValue: 2500,
    expectedValue: 2000,
    dateRange: RANGE,
  });

  it('creates an alert and suppresses an identical open duplicate', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const first = await createAlert(tdb.db, input(ws.id), {
      webhookEmitter: () => undefined,
    });
    expect(first.created).toBe(true);
    const second = await createAlert(tdb.db, input(ws.id), {
      webhookEmitter: () => undefined,
    });
    expect(second.created).toBe(false);
    expect(second.alert.id).toBe(first.alert.id);
  });

  it('treats a different range or target as a different alert', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const first = await createAlert(tdb.db, input(ws.id), {
      webhookEmitter: () => undefined,
    });
    expect(first.created).toBe(true);
    const otherRange = await createAlert(
      tdb.db,
      {
        ...input(ws.id),
        dateRange: { start_date: '2026-10-11', end_date: '2026-10-20' },
      },
      { webhookEmitter: () => undefined },
    );
    expect(otherRange.created).toBe(true);
    const otherTarget = await createAlert(
      tdb.db,
      { ...input(ws.id), expectedValue: 1800 },
      { webhookEmitter: () => undefined },
    );
    expect(otherTarget.created).toBe(true);
  });

  it('logs alert creation to the activity log (R17)', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const result = await createAlert(tdb.db, input(ws.id), {
      webhookEmitter: () => undefined,
    });
    const entries = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      entries.some(
        (entry) =>
          entry.action === 'alert.created' &&
          entry.summary.includes(result.alert.id),
      ),
    ).toBe(true);
  });

  it('emails the workspace owner through the injected sender', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const sent: { to: string; subject: string }[] = [];
    const result = await createAlert(tdb.db, input(ws.id), {
      emailSender: (message) => {
        sent.push({ to: message.to, subject: message.subject });
      },
      webhookEmitter: () => undefined,
    });
    expect(result.emailSent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('owner@example.test');
    expect(sent[0]?.subject).toContain('Cost per lead');
  });

  it('keeps the alert when the email sender throws', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const result = await createAlert(tdb.db, input(ws.id), {
      emailSender: () => {
        throw new Error('SMTP down');
      },
      webhookEmitter: () => undefined,
    });
    expect(result.created).toBe(true);
    expect(result.emailSent).toBe(false);
    const entries = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      entries.some((entry) => entry.action === 'alert.email_failed'),
    ).toBe(true);
  });

  it('emits the specific event plus alert.created through the emitter', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const emitted: string[] = [];
    await createAlert(tdb.db, input(ws.id), {
      webhookEmitter: (_db, _wsId, event) => {
        emitted.push(event);
      },
    });
    expect(emitted).toEqual(['goal.breached', 'alert.created']);
  });

  it('does not emit webhooks for duplicates', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    let calls = 0;
    const opts = {
      webhookEmitter: () => {
        calls += 1;
      },
    };
    await createAlert(tdb.db, input(ws.id), opts);
    await createAlert(tdb.db, input(ws.id), opts);
    expect(calls).toBe(2);
  });
});

describe('Alert dispatcher — anomaly persistence', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('persists findings as anomaly alerts, idempotently', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, ws.id, 0);
    const report = detectAnomalies(tdb.db, ws.id);
    expect(report.anomalies).toHaveLength(2);

    const opts = { webhookEmitter: () => undefined };
    const first = await persistAnomalyAlerts(tdb.db, ws.id, report.anomalies, opts);
    expect(first.created).toHaveLength(2);
    expect(
      first.created.map((alert) => alert.kpi_key).sort(),
    ).toEqual(['cpl', 'spend_vs_budget_pacing']);
    expect(first.created[0]?.type).toBe('anomaly');
    expect(
      first.created.every(
        (alert) =>
          alert.date_range_start === '2026-10-29' &&
          alert.date_range_end === '2026-10-29',
      ),
    ).toBe(true);

    const second = await persistAnomalyAlerts(tdb.db, ws.id, report.anomalies, opts);
    expect(second.created).toHaveLength(0);
    expect(second.duplicatesSkipped).toHaveLength(2);
  });
});
