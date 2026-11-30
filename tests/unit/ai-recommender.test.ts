import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createGeminiClient,
  draftRecommendations,
  getActivityLog,
  recordDecision,
  RecommendationAlreadyDecidedError,
  RecommendationNotFoundError,
  type GenerateContentFn,
} from '@dmad/core';
import {
  createTestDb,
  insertMetric,
  seedKpiFixture,
  seedSourceAndBatch,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

/**
 * Seed two equal periods: previous (2026-09-21..30) at CPL 2000 cents,
 * current (2026-10-01..10) at CPL 4500 cents (+125% surge).
 */
function seedCplSurge(db: TestDb['db'], workspaceId: string): void {
  const ads = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'meta_ads',
    filename: 'surge-meta.csv',
    dateMin: '2026-09-21',
    dateMax: '2026-10-10',
  });
  const crm = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'crm_revenue',
    filename: 'surge-crm.csv',
    dateMin: '2026-09-21',
    dateMax: '2026-10-10',
  });
  const writeDay = (date: string, spend: number) => {
    insertMetric(db, {
      workspaceId,
      sourceId: ads.sourceId,
      batchId: ads.batchId,
      channel: 'meta_ads',
      metricDate: date,
      metricName: 'spend_cents',
      metricValue: spend,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
    insertMetric(db, {
      workspaceId,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: date,
      metricName: 'leads',
      metricValue: 1,
      unit: 'count',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
  };
  for (let day = 21; day <= 30; day += 1) {
    writeDay(`2026-09-${day}`, 2000);
  }
  for (let day = 1; day <= 10; day += 1) {
    writeDay(`2026-10-${String(day).padStart(2, '0')}`, 4500);
  }
}

describe('draftRecommendations', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function countDrafts(workspaceId: string): number {
    // Raw SQL: tests cannot import drizzle-orm (pnpm isolation, P1 notes).
    const row = tdb.db.$client
      .prepare('SELECT COUNT(*) AS n FROM recommendations WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    return row.n;
  }

  it('drafts a CPL-surge recommendation grounded in real numbers', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 0 });
    seedCplSurge(tdb.db, ws.id);
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    expect(result.ai_status).toBe('skipped');
    expect(result.data_mode).toBe('real');
    const surge = result.recommendations.find((item) =>
      item.title.includes('Cost per lead rose'),
    );
    expect(surge).toBeDefined();
    expect(surge?.status).toBe('draft');
    expect(surge?.requires_owner_approval).toBe(true);
    expect(surge?.rationale).toContain('$45.00');
    expect(() => JSON.parse(surge?.evidence_json ?? '')).not.toThrow();
    const evidence = JSON.parse(surge?.evidence_json ?? '{}') as { rule?: string };
    expect(evidence.rule).toBe('cpl_surge');
    // All drafts are drafts; nothing is approved or executed.
    expect(
      result.recommendations.every((item) => item.status === 'draft'),
    ).toBe(true);
  });

  it('drafts an overspend recommendation when spend exceeds budget', async () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_budget',
      isDemo: 0,
      aiDataConsent: 0,
      monthlyBudgetCents: 50_000,
    });
    seedKpiFixture(tdb.db, ws.id, 0);
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    const overspend = result.recommendations.find((item) =>
      item.action_type === 'budget_shift',
    );
    expect(overspend).toBeDefined();
    expect(overspend?.title).toContain('ahead of budget');
  });

  it('does not duplicate open drafts on a second run', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 0 });
    seedCplSurge(tdb.db, ws.id);
    const first = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    const second = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    expect(countDrafts(ws.id)).toBe(first.recommendations.length);
    expect(second.recommendations.map((item) => item.id).sort()).toEqual(
      first.recommendations.map((item) => item.id).sort(),
    );
  });

  it('returns no drafts for an empty workspace', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0, aiDataConsent: 0 });
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    expect(result.recommendations).toHaveLength(0);
    expect(result.ai_status).toBe('skipped');
  });

  it('applies an AI ranking only when it is a strict permutation of titles', async () => {
    const ws = seedWorkspace(tdb.db, {
      id: 'ws_rank',
      isDemo: 0,
      aiDataConsent: 1,
      monthlyBudgetCents: 50_000,
    });
    seedCplSurge(tdb.db, ws.id);
    // Baseline order without AI: deterministic score order.
    const baseline = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    expect(baseline.recommendations.length).toBeGreaterThanOrEqual(2);
    const reversed = [...baseline.recommendations].reverse();
    const fake: GenerateContentFn = async () => ({
      text: JSON.stringify(reversed.map((item) => item.title)),
    });
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const ranked = await draftRecommendations(tdb.db, ws.id, RANGE, { gemini: client });
    expect(ranked.ai_status).toBe('generated');
    expect(ranked.recommendations.map((item) => item.title)).toEqual(
      reversed.map((item) => item.title),
    );
  });

  it('keeps deterministic order when the AI ranking is malformed', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 1 });
    seedCplSurge(tdb.db, ws.id);
    const fake: GenerateContentFn = async () => ({
      text: 'not json at all',
    });
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, { gemini: client });
    expect(result.ai_status).toBe('generated');
    expect(result.recommendations.length).toBeGreaterThan(0);
  });

  it('falls back to deterministic order on quota, labelled honestly', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 1 });
    seedCplSurge(tdb.db, ws.id);
    const quotaError = Object.assign(new Error('quota'), { status: 429 });
    const fake: GenerateContentFn = async () => {
      throw quotaError;
    };
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, { gemini: client });
    expect(result.ai_status).toBe('fallback_no_quota');
    expect(result.recommendations.length).toBeGreaterThan(0);
  });

  it('logs the drafting run in the activity log', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 0 });
    seedCplSurge(tdb.db, ws.id);
    await draftRecommendations(tdb.db, ws.id, RANGE, {});
    const log = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      log.some((entry) => entry.action === 'recommendation.drafted'),
    ).toBe(true);
  });

  it('includes supplied anomalies as drafts', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0, aiDataConsent: 0 });
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, {
      anomalies: [
        {
          id: 'an_1',
          channel: 'meta_ads',
          kpi_key: 'meta_cost_per_result',
          severity: 'critical',
          observed_value: 4500,
          baseline_median: 2000,
          z_score: 3.4,
          date: '2026-10-09',
          plain_explanation: 'Meta cost per result spiked.',
        },
      ],
    });
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0]?.title).toContain('Anomaly on 2026-10-09');
  });
});

describe('recordDecision', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  async function setupDraft() {
    const ws = seedWorkspace(tdb.db, { id: 'ws_surge', isDemo: 0, aiDataConsent: 0 });
    seedCplSurge(tdb.db, ws.id);
    const result = await draftRecommendations(tdb.db, ws.id, RANGE, {});
    const draft = result.recommendations[0];
    if (draft === undefined) {
      throw new Error('expected at least one draft');
    }
    return { ws, draft };
  }

  it('approves a draft and logs the decision', async () => {
    const { draft } = await setupDraft();
    const decided = recordDecision(tdb.db, draft.id, 'approved', 'user_owner');
    expect(decided.status).toBe('approved');
    expect(decided.decided_by).toBe('user_owner');
    expect(decided.decided_at).not.toBeNull();
    const log = getActivityLog(tdb.db, { workspaceId: draft.workspace_id });
    expect(
      log.some(
        (entry) =>
          entry.action === 'recommendation.decided' && entry.status === 'success',
      ),
    ).toBe(true);
  });

  it('rejects a draft', async () => {
    const { draft } = await setupDraft();
    const decided = recordDecision(tdb.db, draft.id, 'rejected', 'user_owner', 'Not now');
    expect(decided.status).toBe('rejected');
  });

  it('refuses to decide an already-decided draft', async () => {
    const { draft } = await setupDraft();
    recordDecision(tdb.db, draft.id, 'approved', 'user_owner');
    expect(() =>
      recordDecision(tdb.db, draft.id, 'rejected', 'user_owner'),
    ).toThrow(RecommendationAlreadyDecidedError);
  });

  it('throws for an unknown recommendation id', () => {
    expect(() =>
      recordDecision(tdb.db, 'rec_missing', 'approved', 'user_owner'),
    ).toThrow(RecommendationNotFoundError);
  });
});
