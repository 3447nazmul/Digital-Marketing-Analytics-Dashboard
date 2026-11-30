import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createGeminiClient,
  explainChange,
  generateWeeklySummary,
  getActivityLog,
  WorkspaceNotFoundError,
  type GenerateContentFn,
} from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

describe('explainChange', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function setupWorkspace(aiDataConsent: 0 | 1) {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, aiDataConsent });
    seedKpiFixture(tdb.db, ws.id, 0);
    return ws;
  }

  it('uses the AI text when the call succeeds', async () => {
    const ws = setupWorkspace(1);
    const fake: GenerateContentFn = async () => ({
      text: 'AI narration: cost per lead held steady.',
    });
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await explainChange(tdb.db, ws.id, 'cpl', RANGE, { gemini: client });
    expect(result.ai_status).toBe('generated');
    expect(result.explanation).toBe('AI narration: cost per lead held steady.');
    expect(result.grounded_metrics).toContainEqual({
      key: 'cpl',
      value: 2500,
      source: expect.stringContaining('fixture-meta-ads.csv'),
    });
    const log = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(log.some((entry) => entry.action === 'ai.explain_change' && entry.status === 'success')).toBe(true);
  });

  it('falls back to real numbers on a 429, without throwing', async () => {
    const ws = setupWorkspace(1);
    const quotaError = Object.assign(new Error('quota'), { status: 429 });
    const fake: GenerateContentFn = async () => {
      throw quotaError;
    };
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await explainChange(tdb.db, ws.id, 'cpl', RANGE, { gemini: client });
    expect(result.ai_status).toBe('fallback_no_quota');
    expect(result.explanation).toContain('$25.00');
    expect(result.explanation).toContain('fixture-meta-ads.csv');
    expect(result.explanation).not.toContain('AI narration');
  });

  it('falls back deterministically when no key is configured', async () => {
    const ws = setupWorkspace(1);
    const client = createGeminiClient({});
    const result = await explainChange(tdb.db, ws.id, 'leads', RANGE, { gemini: client });
    expect(result.ai_status).toBe('fallback_no_quota');
    expect(result.explanation).toContain('Leads was 40');
  });

  it('skips the AI call entirely without consent', async () => {
    const ws = setupWorkspace(0);
    let called = 0;
    const fake: GenerateContentFn = async () => {
      called += 1;
      return { text: 'must not be used' };
    };
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await explainChange(tdb.db, ws.id, 'cpl', RANGE, { gemini: client });
    expect(result.ai_status).toBe('skipped');
    expect(result.explanation).toContain('$25.00');
    expect(called).toBe(0);
    const log = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(log.some((entry) => entry.status === 'blocked_policy')).toBe(true);
  });

  it('says plainly when the metric has no data, naming the missing import', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0, aiDataConsent: 1 });
    const client = createGeminiClient({ apiKey: 'k', generateContent: async () => ({ text: 'x' }) });
    const result = await explainChange(tdb.db, ws.id, 'cpl', RANGE, { gemini: client });
    expect(result.explanation).toContain('no usable data');
    expect(result.explanation).toContain('ad spend export');
    expect(result.grounded_metrics[0]?.value).toBeNull();
  });

  it('includes supplied anomalies in the deterministic text', async () => {
    const ws = setupWorkspace(1);
    const client = createGeminiClient({});
    const result = await explainChange(tdb.db, ws.id, 'cpl', RANGE, {
      gemini: client,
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
    expect(result.explanation).toContain('Meta cost per result spiked.');
    expect(result.explanation).toContain('4500');
  });

  it('throws for an unknown workspace', async () => {
    await expect(
      explainChange(tdb.db, 'ws_missing', 'cpl', RANGE, {}),
    ).rejects.toBeInstanceOf(WorkspaceNotFoundError);
  });
});

describe('generateWeeklySummary', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('builds a deterministic summary with real figures on quota fallback', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, aiDataConsent: 1 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const quotaError = Object.assign(new Error('quota'), { status: 429 });
    const client = createGeminiClient({
      apiKey: 'k',
      generateContent: async () => {
        throw quotaError;
      },
    });
    const result = await generateWeeklySummary(tdb.db, ws.id, '2026-10-01', '2026-10-10', {
      gemini: client,
    });
    expect(result.ai_status).toBe('fallback_no_quota');
    expect(result.summary).toContain('Weekly summary');
    expect(result.summary).toContain('Leads: 40');
    expect(result.summary).toContain('$25.00');
    expect(result.summary).toContain('$4,000.00');
    expect(result.grounded_metrics).toHaveLength(8);
  });

  it('uses the AI summary when the call succeeds', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, aiDataConsent: 1 });
    seedKpiFixture(tdb.db, ws.id, 0);
    const client = createGeminiClient({
      apiKey: 'k',
      generateContent: async () => ({ text: 'A strong week.' }),
    });
    const result = await generateWeeklySummary(tdb.db, ws.id, '2026-10-01', '2026-10-10', {
      gemini: client,
    });
    expect(result.ai_status).toBe('generated');
    expect(result.summary).toBe('A strong week.');
  });
});
