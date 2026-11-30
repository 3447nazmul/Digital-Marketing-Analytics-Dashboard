import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDb,
  insertCampaign,
  insertMetric,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

describe('demo/real isolation triggers (R6)', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function setupRealWorkspace() {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      name: 'Real Co',
    });
    const { sourceId, batchId } = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'meta_ads',
    });
    return { ws, sourceId, batchId };
  }

  function setupDemoWorkspace() {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_demo',
      isDemo: 1,
      name: 'Demo Co',
    });
    const { sourceId, batchId } = seedSourceAndBatch(tdb.db, {
      workspaceId: ws.id,
      channel: 'meta_ads',
    });
    return { ws, sourceId, batchId };
  }

  function metricRows(workspaceId: string) {
    return tdb.db.$client
      .prepare('SELECT id, is_demo FROM daily_metrics WHERE workspace_id = ?')
      .all(workspaceId) as { id: string; is_demo: number }[];
  }

  it('rejects every is_demo=1 metric inserted into an is_demo=0 workspace', () => {
    const { ws, sourceId, batchId } = setupRealWorkspace();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(() =>
        insertMetric(tdb.db, {
          workspaceId: ws.id,
          sourceId,
          batchId,
          channel: 'meta_ads',
          metricDate: '2026-10-01',
          metricName: 'spend_cents',
          metricValue: 100,
          unit: 'currency_cents',
          metricClass: 'kpi_input',
          isDemo: 1,
        }),
      ).toThrowError(/demo\/real isolation violation/);
    }
    // Nothing was written by the rejected attempts.
    expect(metricRows(ws.id)).toHaveLength(0);
  });

  it('rejects every is_demo=0 metric inserted into an is_demo=1 workspace', () => {
    const { ws, sourceId, batchId } = setupDemoWorkspace();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(() =>
        insertMetric(tdb.db, {
          workspaceId: ws.id,
          sourceId,
          batchId,
          channel: 'meta_ads',
          metricDate: '2026-10-01',
          metricName: 'spend_cents',
          metricValue: 100,
          unit: 'currency_cents',
          metricClass: 'kpi_input',
          isDemo: 0,
        }),
      ).toThrowError(/demo\/real isolation violation/);
    }
  });

  it('accepts matching rows on both sides of the boundary', () => {
    const real = setupRealWorkspace();
    const demo = setupDemoWorkspace();
    const realId = insertMetric(tdb.db, {
      workspaceId: real.ws.id,
      sourceId: real.sourceId,
      batchId: real.batchId,
      channel: 'meta_ads',
      metricDate: '2026-10-01',
      metricName: 'spend_cents',
      metricValue: 100,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
    const demoId = insertMetric(tdb.db, {
      workspaceId: demo.ws.id,
      sourceId: demo.sourceId,
      batchId: demo.batchId,
      channel: 'meta_ads',
      metricDate: '2026-10-01',
      metricName: 'spend_cents',
      metricValue: 100,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo: 1,
    });
    expect(realId).toBeTruthy();
    expect(demoId).toBeTruthy();
  });

  it('rejects flipping is_demo on an existing metric row', () => {
    const { ws, sourceId, batchId } = setupRealWorkspace();
    const id = insertMetric(tdb.db, {
      workspaceId: ws.id,
      sourceId,
      batchId,
      channel: 'meta_ads',
      metricDate: '2026-10-01',
      metricName: 'spend_cents',
      metricValue: 100,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
    expect(() =>
      tdb.db.$client
        .prepare('UPDATE daily_metrics SET is_demo = 1 WHERE id = ?')
        .run(id),
    ).toThrowError(/demo\/real isolation violation/);
    const row = metricRows(ws.id)[0];
    expect(row?.is_demo).toBe(0);
  });

  it('rejects mismatched campaign rows on insert and on is_demo update', () => {
    const { ws, sourceId } = setupRealWorkspace();
    expect(() =>
      insertCampaign(tdb.db, {
        workspaceId: ws.id,
        sourceId,
        channel: 'meta_ads',
        name: 'Bad Campaign',
        isDemo: 1,
      }),
    ).toThrowError(/demo\/real isolation violation/);
    const id = insertCampaign(tdb.db, {
      workspaceId: ws.id,
      sourceId,
      channel: 'meta_ads',
      name: 'Good Campaign',
      isDemo: 0,
    });
    expect(() =>
      tdb.db.$client
        .prepare('UPDATE campaigns SET is_demo = 1 WHERE id = ?')
        .run(id),
    ).toThrowError(/demo\/real isolation violation/);
  });

  it('rejects metric rows for a workspace that does not exist (foreign key)', () => {
    const { sourceId, batchId } = setupRealWorkspace();
    expect(() =>
      insertMetric(tdb.db, {
        workspaceId: 'ws_missing',
        sourceId,
        batchId,
        channel: 'meta_ads',
        metricDate: '2026-10-01',
        metricName: 'spend_cents',
        metricValue: 100,
        unit: 'currency_cents',
        metricClass: 'kpi_input',
        isDemo: 0,
      }),
    ).toThrow();
  });
});
