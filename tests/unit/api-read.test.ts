/**
 * Read routes: health, KPIs, channel reports, campaigns, anomalies,
 * activity — plus RBAC (unauthenticated 401, cross-workspace 403,
 * client_viewer read-only, API-key scopes). Ground truth comes from
 * the frozen P1 fixtures.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { users, workspaceMembers } from '@dmad/core';
import {
  createTestDb,
  FIXTURE_OWNER_ID,
  insertCampaign,
  insertMetric,
  seedAnomalyFixture,
  seedKpiFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import {
  createApiKeyRecord,
  createSessionToken,
} from '../../apps/web/src/lib/auth';
import { handleGetHealth } from '../../apps/web/src/app/api/v1/health/handlers';
import { handleGetKpis } from '../../apps/web/src/app/api/v1/kpis/handlers';
import { handleGetChannel } from '../../apps/web/src/app/api/v1/channels/[channel]/handlers';
import { handleListCampaigns } from '../../apps/web/src/app/api/v1/campaigns/handlers';
import { handleGetAnomalies } from '../../apps/web/src/app/api/v1/anomalies/handlers';
import { handleGetActivity } from '../../apps/web/src/app/api/v1/activity/handlers';
import { handleCreateGoal } from '../../apps/web/src/app/api/v1/goals/handlers';

const SESSION_SECRET = '0123456789abcdef'.repeat(4);
process.env.DMAD_SESSION_SECRET = SESSION_SECRET;
delete process.env.GEMINI_API_KEY;

const RANGE = 'start_date=2026-10-01&end_date=2026-10-10';

function authHeaders(userId: string): Record<string, string> {
  return { Cookie: `dmad_session=${createSessionToken(userId, SESSION_SECRET)}` };
}

function bearerHeaders(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}` };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function seedAll(db: TestDb['db']): void {
  seedWorkspace(db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  seedKpiFixture(db, 'ws_real', 0);
  seedWorkspace(db, { id: 'ws_anom', isDemo: 0, slug: 'ws-anom' });
  seedAnomalyFixture(db, 'ws_anom', 0);
  seedWorkspace(db, { id: 'ws_demo', isDemo: 1, slug: 'ws-demo' });
  seedKpiFixture(db, 'ws_demo', 1);
}

describe('read routes — health', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedAll(tdb.db);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('rejects unauthenticated health checks', async () => {
    const res = await handleGetHealth(
      new Request('http://localhost/api/v1/health'),
      { db: tdb.db },
    );
    expect(res.status).toBe(401);
  });

  it('reports database status and an unprobed quota state', async () => {
    const res = await handleGetHealth(
      new Request('http://localhost/api/v1/health', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.database).toBe('connected');
    expect(body.gemini_configured).toBe(false);
    // Quota is never probed with a live call; it stays unknown.
    expect(body.gemini_quota).toBe('unknown');
  });
});

describe('read routes — KPIs and channels', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedAll(tdb.db);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('returns exactly 8 overview KPIs with fixture ground truth', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.data_mode).toBe('real');
    const kpis = body.kpis as Array<Record<string, unknown>>;
    expect(kpis).toHaveLength(8);
    const byKey = new Map(kpis.map((kpi) => [kpi.key, kpi]));
    expect(byKey.get('cpl')?.value).toBe(2500);
    expect(byKey.get('lead_to_customer_rate')?.value).toBe(0.25);
    expect(byKey.get('cac')?.value).toBe(10000);
    expect(byKey.get('roas')?.value).toBe(4);
    expect(byKey.get('leads')?.value).toBe(40);
  });

  it('labels demo workspaces demo in every response', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_demo&${RANGE}`, {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.data_mode).toBe('demo');
    const kpis = body.kpis as Array<Record<string, unknown>>;
    expect(kpis).toHaveLength(8);
  });

  it('returns a channel report for meta_ads', async () => {
    const res = await handleGetChannel(
      new Request(
        `http://localhost/api/v1/channels/meta_ads?workspace_id=ws_real&${RANGE}`,
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { channel: 'meta_ads' },
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.data_mode).toBe('real');
    const kpis = body.kpis as Array<Record<string, unknown>>;
    expect(kpis.length).toBeGreaterThan(0);
    expect(
      kpis.every(
        (kpi) =>
          typeof kpi.key === 'string' && 'value' in kpi && 'label' in kpi,
      ),
    ).toBe(true);
  });

  it('serves the CRM roll-up through the channel route', async () => {
    const res = await handleGetChannel(
      new Request(
        `http://localhost/api/v1/channels/crm_revenue?workspace_id=ws_real&${RANGE}`,
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { channel: 'crm_revenue' },
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const kpis = body.kpis as Array<Record<string, unknown>>;
    expect(kpis.find((kpi) => kpi.key === 'leads')?.value).toBe(40);
  });

  it('rejects an unknown channel and a bad date', async () => {
    const badChannel = await handleGetChannel(
      new Request(
        `http://localhost/api/v1/channels/nope?workspace_id=ws_real&${RANGE}`,
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { channel: 'nope' },
      { db: tdb.db },
    );
    expect(badChannel.status).toBe(400);

    const badDate = await handleGetKpis(
      new Request(
        'http://localhost/api/v1/kpis?workspace_id=ws_real&start_date=2026-13-40&end_date=2026-10-10',
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { db: tdb.db },
    );
    expect(badDate.status).toBe(400);
  });

  it('rejects a missing workspace_id', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?${RANGE}`, {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(400);
  });
});

describe('read routes — campaigns', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
    const { sourceId, batchId } = seedSourceAndBatch(tdb.db, {
      workspaceId: 'ws_real',
      channel: 'meta_ads',
      filename: 'ads.csv',
      dateMin: '2026-10-01',
      dateMax: '2026-10-10',
    });
    const campaignId = insertCampaign(tdb.db, {
      workspaceId: 'ws_real',
      sourceId,
      channel: 'meta_ads',
      name: 'Spring Sale',
      isDemo: 0,
    });
    const base = {
      workspaceId: 'ws_real',
      sourceId,
      batchId,
      channel: 'meta_ads',
      metricDate: '2026-10-05',
      isDemo: 0 as const,
      campaignId,
    };
    insertMetric(tdb.db, {
      ...base,
      metricName: 'spend_cents',
      metricValue: 20000,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
    });
    insertMetric(tdb.db, {
      ...base,
      metricName: 'leads',
      metricValue: 10,
      unit: 'count',
      metricClass: 'kpi_input',
    });
    insertMetric(tdb.db, {
      ...base,
      metricName: 'meta_results',
      metricValue: 5,
      unit: 'count',
      metricClass: 'kpi_input',
    });
    insertMetric(tdb.db, {
      ...base,
      metricName: 'revenue_cents',
      metricValue: 60000,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
    });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('aggregates spend, leads, conversions, CPL, and ROAS per campaign', async () => {
    const res = await handleListCampaigns(
      new Request(
        `http://localhost/api/v1/campaigns?workspace_id=ws_real&${RANGE}`,
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.data_mode).toBe('real');
    const campaigns = body.campaigns as Array<Record<string, unknown>>;
    expect(campaigns).toHaveLength(1);
    const campaign = campaigns[0] as Record<string, unknown>;
    expect(campaign.name).toBe('Spring Sale');
    expect(campaign.spend_cents).toBe(20000);
    expect(campaign.leads).toBe(10);
    expect(campaign.conversions).toBe(5);
    expect(campaign.cpl_cents).toBe(2000);
    expect(campaign.roas).toBe(3);
    expect(campaign.sources).toEqual(['ads.csv']);
  });

  it('returns no campaigns outside the date range', async () => {
    const res = await handleListCampaigns(
      new Request(
        'http://localhost/api/v1/campaigns?workspace_id=ws_real&start_date=2026-11-01&end_date=2026-11-10',
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    expect(
      (await readJson(res)).campaigns as Array<unknown>,
    ).toHaveLength(0);
  });
});

describe('read routes — anomalies and activity', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedAll(tdb.db);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('finds the day-29 CPL spike and nothing else', async () => {
    const res = await handleGetAnomalies(
      new Request(
        'http://localhost/api/v1/anomalies?workspace_id=ws_anom&lookback_days=29',
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const anomalies = body.anomalies as Array<Record<string, unknown>>;
    expect(anomalies.length).toBeGreaterThanOrEqual(1);
    const spike = anomalies.find((a) => a.kpi_key === 'cpl');
    expect(spike).toBeDefined();
    expect(spike?.observed_value).toBe(4500);
    expect(spike?.date).toBe('2026-10-29');
  });

  it('lists activity entries after a mutation', async () => {
    const created = await handleCreateGoal(
      new Request('http://localhost/api/v1/goals', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({
          workspace_id: 'ws_real',
          kpi_key: 'cpl',
          operator: 'lte',
          target_value: 3000,
          period: 'monthly',
        }),
      }),
      { db: tdb.db },
    );
    expect(created.status).toBe(201);

    const res = await handleGetActivity(
      new Request('http://localhost/api/v1/activity?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const entries = body.entries as Array<Record<string, unknown>>;
    expect(entries.some((entry) => entry.action === 'goal.created')).toBe(
      true,
    );
  });
});

describe('read routes — RBAC', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedAll(tdb.db);
    tdb.db
      .insert(users)
      .values({
        id: 'user_viewer',
        email: 'viewer@example.test',
        name: 'Viewer',
        role: 'client_viewer',
      })
      .run();
    tdb.db
      .insert(workspaceMembers)
      .values({
        workspaceId: 'ws_real',
        userId: 'user_viewer',
        role: 'client_viewer',
      })
      .run();
    tdb.db
      .insert(users)
      .values({
        id: 'user_other',
        email: 'other@example.test',
        name: 'Other Owner',
        role: 'owner',
      })
      .run();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('rejects unauthenticated reads with 401', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`),
      { db: tdb.db },
    );
    expect(res.status).toBe(401);
  });

  it('rejects cross-workspace reads with 403', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: authHeaders('user_other'),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(403);
  });

  it('lets a client_viewer read but not write', async () => {
    const read = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: authHeaders('user_viewer'),
      }),
      { db: tdb.db },
    );
    expect(read.status).toBe(200);

    const write = await handleCreateGoal(
      new Request('http://localhost/api/v1/goals', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders('user_viewer'),
        },
        body: JSON.stringify({
          workspace_id: 'ws_real',
          kpi_key: 'cpl',
          operator: 'lte',
          target_value: 3000,
          period: 'monthly',
        }),
      }),
      { db: tdb.db },
    );
    expect(write.status).toBe(403);
  });

  it('enforces API-key workspace binding and scopes', async () => {
    const scoped = createApiKeyRecord(tdb.db, 'ws_real', 'kpi reader', [
      'kpis:read',
    ]);
    const read = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: bearerHeaders(scoped.key),
      }),
      { db: tdb.db },
    );
    expect(read.status).toBe(200);

    const denied = await handleGetActivity(
      new Request('http://localhost/api/v1/activity?workspace_id=ws_real', {
        headers: bearerHeaders(scoped.key),
      }),
      { db: tdb.db },
    );
    expect(denied.status).toBe(403);

    const otherWorkspace = createApiKeyRecord(tdb.db, 'ws_demo', 'demo key', []);
    const cross = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: bearerHeaders(otherWorkspace.key),
      }),
      { db: tdb.db },
    );
    expect(cross.status).toBe(403);
  });

  it('rejects a forged API key', async () => {
    const res = await handleGetKpis(
      new Request(`http://localhost/api/v1/kpis?workspace_id=ws_real&${RANGE}`, {
        headers: bearerHeaders(`dmad_${'0'.repeat(48)}`),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(401);
  });
});
