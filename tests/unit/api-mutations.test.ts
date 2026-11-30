/**
 * Mutation routes: workspaces + members, goals, alerts, recommendations,
 * webhooks (encrypted secrets), and API keys. Every mutation writes an
 * activity-log entry; secrets and key hashes are never returned.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  alerts,
  recommendations,
  users,
} from '@dmad/core';
import {
  createTestDb,
  FIXTURE_OWNER_ID,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import {
  createApiKeyRecord,
  createSessionToken,
  verifyApiKey,
} from '../../apps/web/src/lib/auth';
import { createSecretResolver } from '../../apps/web/src/lib/secrets';
import {
  handleCreateGoal,
  handleListGoals,
  handlePatchGoal,
} from '../../apps/web/src/app/api/v1/goals/handlers';
import {
  handleListAlerts,
  handlePatchAlert,
} from '../../apps/web/src/app/api/v1/alerts/handlers';
import { handleListRecommendations } from '../../apps/web/src/app/api/v1/recommendations/handlers';
import { handleRecommendationDecision } from '../../apps/web/src/app/api/v1/recommendations/[id]/decision/handlers';
import {
  handleCreateWebhook,
  handleListWebhooks,
} from '../../apps/web/src/app/api/v1/webhooks/handlers';
import { handleDeactivateWebhook } from '../../apps/web/src/app/api/v1/webhooks/[id]/handlers';
import {
  handleCreateApiKey,
  handleListApiKeys,
} from '../../apps/web/src/app/api/v1/api-keys/handlers';
import { handleRevokeApiKey } from '../../apps/web/src/app/api/v1/api-keys/[id]/handlers';
import {
  handleCreateWorkspace,
  handleListWorkspaces,
} from '../../apps/web/src/app/api/v1/workspaces/handlers';
import { handleAddMember } from '../../apps/web/src/app/api/v1/workspaces/[id]/members/handlers';

const SESSION_SECRET = '0123456789abcdef'.repeat(4);
process.env.DMAD_SESSION_SECRET = SESSION_SECRET;
process.env.WEBHOOK_ENCRYPTION_KEY = 'fedcba9876543210'.repeat(4);

function authHeaders(userId: string): Record<string, string> {
  return { Cookie: `dmad_session=${createSessionToken(userId, SESSION_SECRET)}` };
}

function post(
  url: string,
  body: Record<string, unknown>,
  userId: string = FIXTURE_OWNER_ID,
): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(userId),
    },
    body: JSON.stringify(body),
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe('mutations — workspaces and members', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
    tdb.db
      .insert(users)
      .values({
        id: 'user_viewer',
        email: 'viewer@example.test',
        name: 'Viewer',
        role: 'client_viewer',
      })
      .run();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('creates a workspace and lists owned + member workspaces', async () => {
    const created = await handleCreateWorkspace(
      post('http://localhost/api/v1/workspaces', {
        name: 'Acme',
        slug: 'acme',
        currency: 'USD',
      }),
      { db: tdb.db },
    );
    expect(created.status).toBe(201);
    const body = await readJson(created);
    const workspace = body.workspace as Record<string, unknown>;
    expect(workspace.slug).toBe('acme');
    expect(workspace.is_demo).toBe(false);

    const listed = await handleListWorkspaces(
      new Request('http://localhost/api/v1/workspaces', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    const workspaces = (await readJson(listed)).workspaces as Array<
      Record<string, unknown>
    >;
    expect(workspaces.map((w) => w.slug)).toContain('acme');
    expect(workspaces.map((w) => w.slug)).toContain('ws-real');
  });

  it('rejects a duplicate slug with 409', async () => {
    const first = await handleCreateWorkspace(
      post('http://localhost/api/v1/workspaces', {
        name: 'Acme',
        slug: 'acme',
      }),
      { db: tdb.db },
    );
    expect(first.status).toBe(201);
    const second = await handleCreateWorkspace(
      post('http://localhost/api/v1/workspaces', {
        name: 'Acme Again',
        slug: 'acme',
      }),
      { db: tdb.db },
    );
    expect(second.status).toBe(409);
  });

  it('seeds a demo workspace when demo=true', async () => {
    const created = await handleCreateWorkspace(
      post('http://localhost/api/v1/workspaces', {
        name: 'Demo Co',
        slug: 'demo-co',
        demo: true,
      }),
      { db: tdb.db },
    );
    expect([200, 201]).toContain(created.status);
    const body = await readJson(created);
    expect((body.workspace as Record<string, unknown>).is_demo).toBe(
      true,
    );
    const again = await handleCreateWorkspace(
      post('http://localhost/api/v1/workspaces', {
        name: 'Demo Co',
        slug: 'demo-co',
        demo: true,
      }),
      { db: tdb.db },
    );
    expect(again.status).toBe(200);
  });

  it('adds a member, upserts the role, and rejects unknown users', async () => {
    const added = await handleAddMember(
      post('http://localhost/api/v1/workspaces/ws_real/members', {
        user_id: 'user_viewer',
        role: 'client_viewer',
      }),
      { id: 'ws_real' },
      { db: tdb.db },
    );
    expect(added.status).toBe(200);
    expect((await readJson(added)).role).toBe('client_viewer');

    const updated = await handleAddMember(
      post('http://localhost/api/v1/workspaces/ws_real/members', {
        user_id: 'user_viewer',
        role: 'owner',
      }),
      { id: 'ws_real' },
      { db: tdb.db },
    );
    expect(updated.status).toBe(200);
    expect((await readJson(updated)).role).toBe('owner');

    const unknown = await handleAddMember(
      post('http://localhost/api/v1/workspaces/ws_real/members', {
        user_id: 'user_ghost',
        role: 'client_viewer',
      }),
      { id: 'ws_real' },
      { db: tdb.db },
    );
    expect(unknown.status).toBe(404);

    const memberRow = tdb.db.$client
      .prepare('SELECT role FROM workspace_members WHERE user_id = ?')
      .get('user_viewer') as { role: string } | undefined;
    expect(memberRow?.role).toBe('owner');
  });
});

describe('mutations — goals', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('creates, lists, and deactivates a goal', async () => {
    const created = await handleCreateGoal(
      post('http://localhost/api/v1/goals', {
        workspace_id: 'ws_real',
        kpi_key: 'cpl',
        operator: 'lte',
        target_value: 3000,
        period: 'monthly',
      }),
      { db: tdb.db },
    );
    expect(created.status).toBe(201);
    const goal = (await readJson(created)).goal as Record<string, unknown>;
    expect(goal.active).toBe(true);

    const listed = await handleListGoals(
      new Request('http://localhost/api/v1/goals?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    expect(
      ((await readJson(listed)).goals as Array<unknown>),
    ).toHaveLength(1);

    const patched = await handlePatchGoal(
      new Request('http://localhost/api/v1/goals', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ goal_id: goal.id, active: false }),
      }),
      { db: tdb.db },
    );
    expect(patched.status).toBe(200);
    expect(
      ((await readJson(patched)).goal as Record<string, unknown>).active,
    ).toBe(false);
  });

  it('rejects a goal for a missing workspace and an unknown goal id', async () => {
    const missing = await handleCreateGoal(
      post('http://localhost/api/v1/goals', {
        workspace_id: 'ws_ghost',
        kpi_key: 'cpl',
        operator: 'lte',
        target_value: 3000,
        period: 'monthly',
      }),
      { db: tdb.db },
    );
    expect(missing.status).toBe(404);

    const patched = await handlePatchGoal(
      new Request('http://localhost/api/v1/goals', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ goal_id: 'goal_ghost', active: false }),
      }),
      { db: tdb.db },
    );
    expect(patched.status).toBe(404);
  });

  it('rejects an invalid goal body with 400', async () => {
    const res = await handleCreateGoal(
      post('http://localhost/api/v1/goals', {
        workspace_id: 'ws_real',
        kpi_key: 'cpl',
        operator: 'between',
        target_value: 3000,
        period: 'monthly',
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(400);
  });
});

describe('mutations — alerts', () => {
  let tdb: TestDb;
  const alertId = 'alert_1';

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
    tdb.db
      .insert(alerts)
      .values({
        id: alertId,
        workspaceId: 'ws_real',
        type: 'goal_breach',
        severity: 'warning',
        kpiKey: 'cpl',
        title: 'CPL above target',
        observedValue: 3000,
        expectedValue: 2500,
        status: 'open',
        createdAt: new Date().toISOString(),
        explanation: 'CPL 3000 exceeded target 2500.',
        dateRangeStart: '2026-10-01',
        dateRangeEnd: '2026-10-10',
      })
      .run();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('lists, acknowledges, and resolves an alert', async () => {
    const listed = await handleListAlerts(
      new Request('http://localhost/api/v1/alerts?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    expect(
      ((await readJson(listed)).alerts as Array<unknown>),
    ).toHaveLength(1);

    const acknowledged = await handlePatchAlert(
      new Request('http://localhost/api/v1/alerts', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({
          alert_id: alertId,
          status: 'acknowledged',
        }),
      }),
      { db: tdb.db },
    );
    expect(acknowledged.status).toBe(200);
    expect(
      ((await readJson(acknowledged)).alert as Record<string, unknown>)
        .status,
    ).toBe('acknowledged');

    const resolved = await handlePatchAlert(
      new Request('http://localhost/api/v1/alerts', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ alert_id: alertId, status: 'resolved' }),
      }),
      { db: tdb.db },
    );
    expect(resolved.status).toBe(200);
    expect(
      ((await readJson(resolved)).alert as Record<string, unknown>).status,
    ).toBe('resolved');
  });

  it('returns 409 when acknowledging an already-resolved alert', async () => {
    const resolved = await handlePatchAlert(
      new Request('http://localhost/api/v1/alerts', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ alert_id: alertId, status: 'resolved' }),
      }),
      { db: tdb.db },
    );
    expect(resolved.status).toBe(200);

    const again = await handlePatchAlert(
      new Request('http://localhost/api/v1/alerts', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({
          alert_id: alertId,
          status: 'acknowledged',
        }),
      }),
      { db: tdb.db },
    );
    expect(again.status).toBe(409);
  });

  it('returns 404 for an unknown alert', async () => {
    const res = await handlePatchAlert(
      new Request('http://localhost/api/v1/alerts', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ alert_id: 'alert_ghost', status: 'resolved' }),
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(404);
  });
});

describe('mutations — recommendations', () => {
  let tdb: TestDb;
  const recommendationId = 'rec_1';

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
    tdb.db
      .insert(recommendations)
      .values({
        id: recommendationId,
        workspaceId: 'ws_real',
        title: 'Shift budget to the winning campaign',
        rationale: 'One campaign beats the others on CPL.',
        actionType: 'budget_shift',
        expectedImpactScore: 70,
        evidenceJson: '{}',
        status: 'draft',
        decidedBy: null,
        decidedAt: null,
        createdAt: new Date().toISOString(),
      })
      .run();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('lists drafts with requires_owner_approval and records a decision', async () => {
    const listed = await handleListRecommendations(
      new Request(
        'http://localhost/api/v1/recommendations?workspace_id=ws_real',
        { headers: authHeaders(FIXTURE_OWNER_ID) },
      ),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    const items = (await readJson(listed)).recommendations as Array<
      Record<string, unknown>
    >;
    expect(items).toHaveLength(1);
    expect(items[0]?.requires_owner_approval).toBe(true);
    expect(items[0]?.status).toBe('draft');

    const decided = await handleRecommendationDecision(
      new Request('http://localhost/api/v1/recommendations/rec_1/decision', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ decision: 'approved' }),
      }),
      { id: recommendationId },
      { db: tdb.db },
    );
    expect(decided.status).toBe(200);
    const decisionBody = await readJson(decided);
    expect(decisionBody.status).toBe('approved');
    expect(decisionBody.decided_at).not.toBeNull();
  });

  it('returns 409 for a second decision', async () => {
    const first = await handleRecommendationDecision(
      new Request('http://localhost/api/v1/recommendations/rec_1/decision', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ decision: 'rejected' }),
      }),
      { id: recommendationId },
      { db: tdb.db },
    );
    expect(first.status).toBe(200);
    const second = await handleRecommendationDecision(
      new Request('http://localhost/api/v1/recommendations/rec_1/decision', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(FIXTURE_OWNER_ID),
        },
        body: JSON.stringify({ decision: 'approved' }),
      }),
      { id: recommendationId },
      { db: tdb.db },
    );
    expect(second.status).toBe(409);
  });
});

describe('mutations — webhooks', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('creates a subscription, returns the secret once, and encrypts it at rest', async () => {
    const created = await handleCreateWebhook(
      post('http://localhost/api/v1/webhooks', {
        workspace_id: 'ws_real',
        url: 'https://example.test/hook',
        events: ['anomaly.detected'],
      }),
      { db: tdb.db },
    );
    expect(created.status).toBe(201);
    const body = await readJson(created);
    const secret = body.signing_secret as string;
    expect(secret.startsWith('whsec_')).toBe(true);

    const row = tdb.db.$client
      .prepare(
        'SELECT secret_encrypted, active FROM webhook_subscriptions WHERE workspace_id = ?',
      )
      .get('ws_real') as
      | { secret_encrypted: string; active: number }
      | undefined;
    expect(row).toBeDefined();
    expect(row?.secret_encrypted).not.toBe(secret);
    expect(row?.secret_encrypted.startsWith('wh1.')).toBe(true);
    const resolver = createSecretResolver();
    expect(
      resolver({ secretEncrypted: row?.secret_encrypted ?? null }),
    ).toBe(secret);

    const listed = await handleListWebhooks(
      new Request('http://localhost/api/v1/webhooks?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    const webhooks = (await readJson(listed)).webhooks as Array<
      Record<string, unknown>
    >;
    expect(webhooks).toHaveLength(1);
    expect(webhooks[0]).not.toHaveProperty('signing_secret');
    expect(webhooks[0]).not.toHaveProperty('secretEncrypted');
    expect(webhooks[0]?.events).toEqual(['anomaly.detected']);
  });

  it('deactivates a subscription', async () => {
    const created = await handleCreateWebhook(
      post('http://localhost/api/v1/webhooks', {
        workspace_id: 'ws_real',
        url: 'https://example.test/hook',
        events: ['goal.breached'],
      }),
      { db: tdb.db },
    );
    const id = (await readJson(created)).id as string;
    const deactivated = await handleDeactivateWebhook(
      new Request(`http://localhost/api/v1/webhooks/${id}`, {
        method: 'DELETE',
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { id },
      { db: tdb.db },
    );
    expect(deactivated.status).toBe(200);
    expect((await readJson(deactivated)).active).toBe(false);
    const row = tdb.db.$client
      .prepare('SELECT active FROM webhook_subscriptions WHERE id = ?')
      .get(id) as { active: number } | undefined;
    expect(row?.active).toBe(0);
  });

  it('returns 500 server_misconfigured when the encryption key is missing', async () => {
    const saved = process.env.WEBHOOK_ENCRYPTION_KEY;
    delete process.env.WEBHOOK_ENCRYPTION_KEY;
    try {
      const res = await handleCreateWebhook(
        post('http://localhost/api/v1/webhooks', {
          workspace_id: 'ws_real',
          url: 'https://example.test/hook',
          events: ['anomaly.detected'],
        }),
        { db: tdb.db },
      );
      expect(res.status).toBe(500);
      expect((await readJson(res)).code).toBe('server_misconfigured');
    } finally {
      process.env.WEBHOOK_ENCRYPTION_KEY = saved;
    }
  });
});

describe('mutations — API keys', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('mints a key once, lists without hashes, and revokes', async () => {
    const created = await handleCreateApiKey(
      post('http://localhost/api/v1/api-keys', {
        workspace_id: 'ws_real',
        name: 'n8n',
        scopes: ['kpis:read'],
      }),
      { db: tdb.db },
    );
    expect(created.status).toBe(201);
    const body = await readJson(created);
    const key = body.key as string;
    expect(key.startsWith('dmad_')).toBe(true);
    expect(body).not.toHaveProperty('keyHash');
    expect(body).not.toHaveProperty('key_hash');

    const listed = await handleListApiKeys(
      new Request('http://localhost/api/v1/api-keys?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    const keys = (await readJson(listed)).api_keys as Array<
      Record<string, unknown>
    >;
    expect(keys).toHaveLength(1);
    expect(keys[0]?.key_prefix).toBe(key.slice(0, 13));
    expect(keys[0]).not.toHaveProperty('key');

    const id = keys[0]?.id as string;
    const revoked = await handleRevokeApiKey(
      new Request(`http://localhost/api/v1/api-keys/${id}`, {
        method: 'DELETE',
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { id },
      { db: tdb.db },
    );
    expect(revoked.status).toBe(200);
    expect((await readJson(revoked)).revoked).toBe(true);

    const after = await handleListApiKeys(
      new Request('http://localhost/api/v1/api-keys?workspace_id=ws_real', {
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { db: tdb.db },
    );
    expect(
      ((await readJson(after)).api_keys as Array<unknown>),
    ).toHaveLength(0);
  });

  it('a revoked key stops authenticating', async () => {
    const created = createApiKeyRecord(tdb.db, 'ws_real', 'temp', []);
    const id = created.id;
    const revoked = await handleRevokeApiKey(
      new Request(`http://localhost/api/v1/api-keys/${id}`, {
        method: 'DELETE',
        headers: authHeaders(FIXTURE_OWNER_ID),
      }),
      { id },
      { db: tdb.db },
    );
    expect(revoked.status).toBe(200);
    expect(verifyApiKey(tdb.db, created.key)).toBeNull();
  });
});
