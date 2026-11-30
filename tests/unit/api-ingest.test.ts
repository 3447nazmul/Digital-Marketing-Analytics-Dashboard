/**
 * Ingest routes: CSV multipart upload and manual entry. Structural
 * file problems and bad rows are rejected with 400s; a fully rejected
 * file writes nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDb,
  FIXTURE_OWNER_ID,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import { createSessionToken } from '../../apps/web/src/lib/auth';
import { handleIngestCsv } from '../../apps/web/src/app/api/v1/ingest/csv/handlers';
import { handleIngestManual } from '../../apps/web/src/app/api/v1/ingest/manual/handlers';
import { handleGetKpis } from '../../apps/web/src/app/api/v1/kpis/handlers';

const SESSION_SECRET = '0123456789abcdef'.repeat(4);
process.env.DMAD_SESSION_SECRET = SESSION_SECRET;

function authHeaders(): Record<string, string> {
  return { Cookie: `dmad_session=${createSessionToken(FIXTURE_OWNER_ID, SESSION_SECRET)}` };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe('ingest — CSV upload', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('imports a well-formed meta_ads CSV and the numbers show up in KPIs', async () => {
    const csv = [
      'date,spend,results',
      '2026-10-01,100.00,5',
      '2026-10-02,50.00,3',
    ].join('\n');
    const form = new FormData();
    form.append('workspace_id', 'ws_real');
    form.append('channel', 'meta_ads');
    form.append('file', new File([csv], 'ads.csv', { type: 'text/csv' }));
    const res = await handleIngestCsv(
      new Request('http://localhost/api/v1/ingest/csv', {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.rows_inserted).toBe(4);
    expect(body.rows_rejected).toBe(0);
    expect(body.date_min).toBe('2026-10-01');
    expect(body.date_max).toBe('2026-10-02');

    const kpis = await handleGetKpis(
      new Request(
        'http://localhost/api/v1/kpis?workspace_id=ws_real&channel=meta_ads&start_date=2026-10-01&end_date=2026-10-02',
        { headers: authHeaders() },
      ),
      { db: tdb.db },
    );
    expect(kpis.status).toBe(200);
    const kpiBody = await readJson(kpis);
    const rows = kpiBody.kpis as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.key === 'meta_results')?.value).toBe(8);
    expect(
      rows.find((row) => row.key === 'meta_cost_per_result')?.value,
    ).toBe(1875);
  });

  it('rejects a CSV whose rows are all bad, with the rejected lines listed', async () => {
    const csv = ['date,spend,results', 'not-a-date,10,2'].join('\n');
    const form = new FormData();
    form.append('workspace_id', 'ws_real');
    form.append('channel', 'meta_ads');
    form.append('file', new File([csv], 'bad.csv', { type: 'text/csv' }));
    const res = await handleIngestCsv(
      new Request('http://localhost/api/v1/ingest/csv', {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(400);
    const body = await readJson(res);
    const rejected = body.details as Array<Record<string, unknown>>;
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    expect(rejected[0]?.line).toBe(2);
  });

  it('rejects a missing file and a missing channel', async () => {
    const noFile = new FormData();
    noFile.append('workspace_id', 'ws_real');
    noFile.append('channel', 'meta_ads');
    const resNoFile = await handleIngestCsv(
      new Request('http://localhost/api/v1/ingest/csv', {
        method: 'POST',
        headers: authHeaders(),
        body: noFile,
      }),
      { db: tdb.db },
    );
    expect(resNoFile.status).toBe(400);

    const csv = 'date,spend\n2026-10-01,10\n';
    const noChannel = new FormData();
    noChannel.append('workspace_id', 'ws_real');
    noChannel.append('file', new File([csv], 'ads.csv'));
    const resNoChannel = await handleIngestCsv(
      new Request('http://localhost/api/v1/ingest/csv', {
        method: 'POST',
        headers: authHeaders(),
        body: noChannel,
      }),
      { db: tdb.db },
    );
    expect(resNoChannel.status).toBe(400);
  });

  it('rejects an upload to a workspace the caller cannot write', async () => {
    const csv = 'date,spend\n2026-10-01,10\n';
    const form = new FormData();
    form.append('workspace_id', 'ws_ghost');
    form.append('channel', 'meta_ads');
    form.append('file', new File([csv], 'ads.csv'));
    const res = await handleIngestCsv(
      new Request('http://localhost/api/v1/ingest/csv', {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(404);
  });
});

describe('ingest — manual entry', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0, slug: 'ws-real' });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function manualRequest(body: Record<string, unknown>): Request {
    return new Request('http://localhost/api/v1/ingest/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    });
  }

  it('imports a hand-entered metric', async () => {
    const res = await handleIngestManual(
      manualRequest({
        workspace_id: 'ws_real',
        channel: 'crm_revenue',
        metric_date: '2026-10-05',
        metrics: [{ metric_name: 'leads', metric_value: 7, unit: 'count' }],
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    expect(body.rows_inserted).toBe(1);
    expect(body.rows_rejected).toBe(0);
  });

  it('rejects a known metric with the wrong unit', async () => {
    const res = await handleIngestManual(
      manualRequest({
        workspace_id: 'ws_real',
        channel: 'meta_ads',
        metric_date: '2026-10-05',
        metrics: [
          { metric_name: 'spend_cents', metric_value: 100, unit: 'count' },
        ],
      }),
      { db: tdb.db },
    );
    expect(res.status).toBe(400);
  });

  it('rejects an empty metrics array and a bad date', async () => {
    const empty = await handleIngestManual(
      manualRequest({
        workspace_id: 'ws_real',
        channel: 'crm_revenue',
        metric_date: '2026-10-05',
        metrics: [],
      }),
      { db: tdb.db },
    );
    expect(empty.status).toBe(400);

    const badDate = await handleIngestManual(
      manualRequest({
        workspace_id: 'ws_real',
        channel: 'crm_revenue',
        metric_date: '2026-02-30',
        metrics: [{ metric_name: 'leads', metric_value: 1, unit: 'count' }],
      }),
      { db: tdb.db },
    );
    expect(badDate.status).toBe(400);
  });
});
