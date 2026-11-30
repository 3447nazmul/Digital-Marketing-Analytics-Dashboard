import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  answerQuestion,
  createGeminiClient,
  planQuestion,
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

function seedComparisonData(db: TestDb['db'], workspaceId: string): void {
  const ads = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'meta_ads',
    filename: 'cmp-meta.csv',
    dateMin: '2026-09-21',
    dateMax: '2026-10-10',
  });
  const crm = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'crm_revenue',
    filename: 'cmp-crm.csv',
    dateMin: '2026-09-21',
    dateMax: '2026-10-10',
  });
  const writeDay = (date: string, spend: number, leads: number) => {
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
      metricValue: leads,
      unit: 'count',
      metricClass: 'kpi_input',
      isDemo: 0,
    });
  };
  for (let day = 21; day <= 30; day += 1) {
    writeDay(`2026-09-${day}`, 10_000, 9);
  }
  for (let day = 1; day <= 10; day += 1) {
    writeDay(`2026-10-${String(day).padStart(2, '0')}`, 10_000, 4);
  }
}

describe('planQuestion — bounded intent planner', () => {
  it('maps CPL and comparison phrasing', () => {
    expect(planQuestion('What is my cost per lead?')).toEqual({
      kind: 'kpi',
      kpiKey: 'cpl',
      channel: undefined,
    });
    expect(planQuestion('Why did cost per lead rise?')).toEqual({
      kind: 'comparison',
      kpiKey: 'cpl',
      channel: undefined,
    });
  });

  it('maps channel-specific phrasing', () => {
    expect(planQuestion('What is the Meta cost per result?')).toEqual({
      kind: 'kpi',
      kpiKey: 'meta_cost_per_result',
      channel: 'meta_ads',
    });
  });

  it('maps spend and revenue-by-source intents', () => {
    expect(planQuestion('How much did I spend?').kind).toBe('spend');
    expect(planQuestion('Which source brings the most revenue?').kind).toBe(
      'revenue-by-source',
    );
  });

  it('returns unknown for out-of-scope questions', () => {
    expect(planQuestion('What is the weather today?')).toEqual({ kind: 'unknown' });
  });
});

describe('answerQuestion', () => {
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

  const noKeyClient = () => createGeminiClient({});

  it('answers a CPL question with exact grounded numbers', async () => {
    const ws = setupWorkspace(1);
    const result = await answerQuestion(tdb.db, ws.id, 'What is my cost per lead?', RANGE, {
      gemini: noKeyClient(),
    });
    expect(result.unanswerable).toBe(false);
    expect(result.answer).toContain('$25.00');
    expect(result.grounded_metrics).toContainEqual({
      key: 'cpl',
      value: 2500,
      source: expect.stringContaining('fixture-meta-ads.csv'),
    });
    expect(result.ai_status).toBe('fallback_no_quota');
  });

  it('returns unanswerable for a channel with no data, naming the import', async () => {
    const ws = setupWorkspace(1);
    const result = await answerQuestion(
      tdb.db,
      ws.id,
      'What are my non-brand organic clicks?',
      RANGE,
      { gemini: noKeyClient() },
    );
    expect(result.unanswerable).toBe(true);
    expect(result.answer).toContain('Search Console');
  });

  it('returns unanswerable for out-of-scope questions', async () => {
    const ws = setupWorkspace(1);
    const result = await answerQuestion(tdb.db, ws.id, 'What is the weather?', RANGE, {
      gemini: noKeyClient(),
    });
    expect(result.unanswerable).toBe(true);
    expect(result.answer).toContain('cost per lead');
  });

  it('answers a why-did-leads-fall comparison with both periods', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_cmp', isDemo: 0, aiDataConsent: 1 });
    seedComparisonData(tdb.db, ws.id);
    const result = await answerQuestion(tdb.db, ws.id, 'Why did leads fall?', RANGE, {
      gemini: noKeyClient(),
    });
    expect(result.unanswerable).toBe(false);
    expect(result.answer).toContain('40');
    expect(result.answer).toContain('90');
    expect(result.answer).toContain('-55.6%');
    expect(result.answer).toContain('does not prove');
  });

  it('answers a spend question with the total and no-budget note', async () => {
    const ws = setupWorkspace(1);
    const result = await answerQuestion(tdb.db, ws.id, 'How much did I spend?', RANGE, {
      gemini: noKeyClient(),
    });
    expect(result.unanswerable).toBe(false);
    expect(result.answer).toContain('$1,000.00');
  });

  it('answers revenue by source from imported rows', async () => {
    const ws = setupWorkspace(1);
    const result = await answerQuestion(
      tdb.db,
      ws.id,
      'Which source brings the most revenue?',
      RANGE,
      { gemini: noKeyClient() },
    );
    expect(result.unanswerable).toBe(false);
    expect(result.answer).toContain('Unattributed');
    expect(result.answer).toContain('$4,000.00');
  });

  it('is unanswerable when nothing has been imported and no range is given', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_empty', isDemo: 0, aiDataConsent: 1 });
    const result = await answerQuestion(tdb.db, ws.id, 'What is my cost per lead?', undefined, {
      gemini: noKeyClient(),
    });
    expect(result.unanswerable).toBe(true);
    expect(result.answer).toContain('No data has been imported');
  });

  it('uses AI narration when the call succeeds', async () => {
    const ws = setupWorkspace(1);
    const fake: GenerateContentFn = async () => ({
      text: 'Narrated: cost per lead was $25.00.',
    });
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await answerQuestion(tdb.db, ws.id, 'What is my cost per lead?', RANGE, {
      gemini: client,
    });
    expect(result.ai_status).toBe('generated');
    expect(result.answer).toContain('Narrated:');
  });

  it('never sends data to the model without consent', async () => {
    const ws = setupWorkspace(0);
    let called = 0;
    const fake: GenerateContentFn = async () => {
      called += 1;
      return { text: 'must not be used' };
    };
    const client = createGeminiClient({ apiKey: 'k', generateContent: fake });
    const result = await answerQuestion(tdb.db, ws.id, 'What is my cost per lead?', RANGE, {
      gemini: client,
    });
    expect(result.ai_status).toBe('skipped');
    expect(result.answer).toContain('$25.00');
    expect(called).toBe(0);
  });
});
