/**
 * AI routes (ask + summary) with an injected fake Gemini generator, and
 * report routes (snapshot, PDF via an injected browser factory,
 * download, share-token hashing). No live network or browser is used.
 */
import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGeminiClient } from '@dmad/core';
import {
  createTestDb,
  FIXTURE_OWNER_ID,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import { createSessionToken } from '../../apps/web/src/lib/auth';
import { handleAiAsk } from '../../apps/web/src/app/api/v1/ai/ask/handlers';
import { handleAiSummary } from '../../apps/web/src/app/api/v1/ai/summary/handlers';
import {
  handleCreateReport,
  handleListReports,
} from '../../apps/web/src/app/api/v1/reports/handlers';
import { handleDownloadReport } from '../../apps/web/src/app/api/v1/reports/[id]/download/handlers';

const SESSION_SECRET = '0123456789abcdef'.repeat(4);
process.env.DMAD_SESSION_SECRET = SESSION_SECRET;
delete process.env.GEMINI_API_KEY;

const RANGE = 'start_date=2026-10-01&end_date=2026-10-10';

function authHeaders(): Record<string, string> {
  return { Cookie: `dmad_session=${createSessionToken(FIXTURE_OWNER_ID, SESSION_SECRET)}` };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const fakeGemini = createGeminiClient({
  apiKey: 'test-key',
  generateContent: async () => ({
    text: 'AI narration: spend is steady and leads are growing.',
  }),
});

describe('ai routes', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      slug: 'ws-real',
      aiDataConsent: 1,
    });
    seedKpiFixture(tdb.db, 'ws_real', 0);
    seedWorkspace(tdb.db, {
      id: 'ws_noconsent',
      isDemo: 0,
      slug: 'ws-noconsent',
      aiDataConsent: 0,
    });
    seedKpiFixture(tdb.db, 'ws_noconsent', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function askRequest(body: Record<string, unknown>): Request {
    return new Request('http://localhost/api/v1/ai/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    });
  }

  it('answers a grounded question with the fake model', async () => {
    const res = await handleAiAsk(
      askRequest({
        workspace_id: 'ws_real',
        question: 'What was our cost per lead?',
        start_date: '2026-10-01',
        end_date: '2026-10-10',
      }),
      { db: tdb.db, gemini: fakeGemini },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.unanswerable).toBe(false);
    expect(body.ai_status).toBe('generated');
    const grounded = body.grounded_metrics as Array<Record<string, unknown>>;
    expect(grounded.some((metric) => metric.key === 'cpl')).toBe(true);
    expect(typeof body.answer).toBe('string');
    expect((body.answer as string).length).toBeGreaterThan(0);
  });

  it('marks a question about missing data unanswerable', async () => {
    const res = await handleAiAsk(
      askRequest({
        workspace_id: 'ws_real',
        question: 'How did our email campaigns perform?',
        start_date: '2026-10-01',
        end_date: '2026-10-10',
      }),
      { db: tdb.db, gemini: fakeGemini },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.unanswerable).toBe(true);
  });

  it('rejects a half-open date range with 400', async () => {
    const res = await handleAiAsk(
      askRequest({
        workspace_id: 'ws_real',
        question: 'What was our cost per lead?',
        start_date: '2026-10-01',
      }),
      { db: tdb.db, gemini: fakeGemini },
    );
    expect(res.status).toBe(400);
  });

  it('returns a deterministic summary without consent, honestly labelled', async () => {
    const res = await handleAiSummary(
      new Request('http://localhost/api/v1/ai/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          workspace_id: 'ws_noconsent',
          week_start: '2026-10-01',
          week_end: '2026-10-10',
        }),
      }),
      {
        workspace_id: 'ws_noconsent',
        week_start: '2026-10-01',
        week_end: '2026-10-10',
      },
      { db: tdb.db, gemini: fakeGemini },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.ai_status).toBe('skipped');
    expect(typeof body.summary).toBe('string');
    expect((body.summary as string).length).toBeGreaterThan(0);
  });

  it('returns an AI summary with consent and a working key', async () => {
    const res = await handleAiSummary(
      new Request('http://localhost/api/v1/ai/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          workspace_id: 'ws_real',
          week_start: '2026-10-01',
          week_end: '2026-10-10',
        }),
      }),
      {
        workspace_id: 'ws_real',
        week_start: '2026-10-01',
        week_end: '2026-10-10',
      },
      { db: tdb.db, gemini: fakeGemini },
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.ai_status).toBe('generated');
    expect(body.summary).toContain('AI narration');
  });
});

describe('report routes', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, {
      id: 'ws_real',
      isDemo: 0,
      slug: 'ws-real',
      aiDataConsent: 1,
    });
    seedKpiFixture(tdb.db, 'ws_real', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function reportRequest(body: Record<string, unknown>): Request {
    return new Request('http://localhost/api/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    });
  }

  it('generates a JSON snapshot with a hashed share token', async () => {
    const res = await handleCreateReport(
      reportRequest({
        workspace_id: 'ws_real',
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'json',
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.data_mode).toBe('real');
    expect(body.ai_status).toBe('skipped');
    expect(body.pdf_url).toBeUndefined();
    const shareUrl = body.share_url as string;
    expect(shareUrl.startsWith('/portal/ws-real?token=')).toBe(true);
    const token = shareUrl.split('token=')[1] as string;
    const row = tdb.db.$client
      .prepare(
        'SELECT share_token_hash, share_expires_at FROM reports WHERE id = ?',
      )
      .get(body.report_id as string) as
      | { share_token_hash: string | null; share_expires_at: string | null }
      | undefined;
    expect(row?.share_token_hash).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
    expect(row?.share_expires_at).not.toBeNull();
  });

  it('renders a PDF with an injected browser factory and serves it', async () => {
    const fakePdf = new TextEncoder().encode('%PDF-1.4 fake-bytes');
    const res = await handleCreateReport(
      reportRequest({
        workspace_id: 'ws_real',
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'pdf',
      }),
      {
        db: tdb.db,
        browserFactory: async () => fakePdf,
      },
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.pdf_url).toBe(
      `/api/v1/reports/${body.report_id as string}/download`,
    );

    const row = tdb.db.$client
      .prepare('SELECT pdf_path FROM reports WHERE id = ?')
      .get(body.report_id as string) as
      | { pdf_path: string | null }
      | undefined;
    const pdfPath = row?.pdf_path as string;
    try {
      const download = await handleDownloadReport(
        new Request(
          `http://localhost/api/v1/reports/${body.report_id as string}/download`,
          { headers: authHeaders() },
        ),
        { id: body.report_id as string },
        { db: tdb.db },
      );
      expect(download.status).toBe(200);
      expect(download.headers.get('Content-Type')).toBe('application/pdf');
      const bytes = new Uint8Array(await download.arrayBuffer());
      expect(bytes).toEqual(fakePdf);
    } finally {
      await unlink(pdfPath).catch(() => undefined);
    }
  });

  it('omits pdf_url when rendering fails, keeping the snapshot', async () => {
    const res = await handleCreateReport(
      reportRequest({
        workspace_id: 'ws_real',
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'pdf',
      }),
      {
        db: tdb.db,
        browserFactory: async () => {
          throw new Error('chromium unavailable');
        },
      },
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.pdf_url).toBeUndefined();
    expect(body.report_id).toBeDefined();
  });

  it('returns 404 for a download when no PDF was rendered', async () => {
    const created = await handleCreateReport(
      reportRequest({
        workspace_id: 'ws_real',
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'json',
      }),
      { db: tdb.db },
    );
    const reportId = (await readJson(created)).report_id as string;
    const download = await handleDownloadReport(
      new Request(
        `http://localhost/api/v1/reports/${reportId}/download`,
        { headers: authHeaders() },
      ),
      { id: reportId },
      { db: tdb.db },
    );
    expect(download.status).toBe(404);
  });

  it('lists reports with derived ai_status', async () => {
    await handleCreateReport(
      reportRequest({
        workspace_id: 'ws_real',
        period_start: '2026-10-01',
        period_end: '2026-10-10',
        format: 'json',
      }),
      { db: tdb.db },
    );
    const listed = await handleListReports(
      new Request('http://localhost/api/v1/reports?workspace_id=ws_real', {
        headers: authHeaders(),
      }),
      { db: tdb.db },
    );
    expect(listed.status).toBe(200);
    const items = (await readJson(listed)).reports as Array<
      Record<string, unknown>
    >;
    expect(items).toHaveLength(1);
    expect(items[0]?.ai_status).toBe('skipped');
    expect(items[0]?.period_start).toBe('2026-10-01');
  });
});
