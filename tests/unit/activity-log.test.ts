import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getActivityLog, logActivity } from '@dmad/core';
import { createTestDb, seedWorkspace, type TestDb } from '@dmad/test-utils';

describe('activity log (R17)', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('appends entries and reads them back, newest first', () => {
    const first = logActivity(tdb.db, {
      workspaceId: 'ws_real',
      actorType: 'autonomous_worker',
      actorId: 'worker',
      action: 'anomaly-scan',
      status: 'success',
      summary: 'No anomalies found.',
    });
    const second = logActivity(tdb.db, {
      workspaceId: 'ws_real',
      actorType: 'user',
      actorId: 'user_owner',
      action: 'report.generate',
      status: 'success',
      summary: 'Report generated.',
      metadata: { report_id: 'rep_1' },
    });
    expect(first).not.toBe(second);
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_real' });
    expect(entries).toHaveLength(2);
    expect(entries[0]?.action).toBe('report.generate');
    expect(entries[1]?.action).toBe('anomaly-scan');
    expect(JSON.parse(entries[0]?.metadataJson ?? '{}')).toEqual({
      report_id: 'rep_1',
    });
    expect(entries[1]?.metadataJson).toBeNull();
  });

  it('never mixes workspaces', () => {
    logActivity(tdb.db, {
      workspaceId: 'ws_real',
      actorType: 'user',
      actorId: 'u1',
      action: 'real-action',
      status: 'success',
      summary: 'real',
    });
    logActivity(tdb.db, {
      workspaceId: 'ws_demo',
      actorType: 'user',
      actorId: 'u1',
      action: 'demo-action',
      status: 'success',
      summary: 'demo',
    });
    expect(
      getActivityLog(tdb.db, { workspaceId: 'ws_real' }).map((e) => e.action),
    ).toEqual(['real-action']);
    expect(
      getActivityLog(tdb.db, { workspaceId: 'ws_demo' }).map((e) => e.action),
    ).toEqual(['demo-action']);
  });

  it('filters by actor type and clamps the limit to 100', () => {
    for (let i = 0; i < 105; i += 1) {
      logActivity(tdb.db, {
        workspaceId: 'ws_real',
        actorType: i % 2 === 0 ? 'autonomous_worker' : 'user',
        actorId: 'actor',
        action: `action-${i}`,
        status: 'success',
        summary: `entry ${i}`,
      });
    }
    const all = getActivityLog(tdb.db, {
      workspaceId: 'ws_real',
      limit: 500,
    });
    expect(all).toHaveLength(100);
    const workers = getActivityLog(tdb.db, {
      workspaceId: 'ws_real',
      actorType: 'autonomous_worker',
      limit: 100,
    });
    expect(workers).toHaveLength(53);
    expect(workers.every((e) => e.actorType === 'autonomous_worker')).toBe(
      true,
    );
  });

  it('rejects non-serialisable metadata instead of writing corrupt rows', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(() =>
      logActivity(tdb.db, {
        workspaceId: 'ws_real',
        actorType: 'user',
        actorId: 'u1',
        action: 'bad',
        status: 'failed',
        summary: 'circular metadata',
        metadata: circular,
      }),
    ).toThrow();
    expect(getActivityLog(tdb.db, { workspaceId: 'ws_real' })).toHaveLength(
      0,
    );
  });
});
