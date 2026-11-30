import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deliverWebhook,
  emitWebhookEvent,
  getActivityLog,
  signPayload,
  webhookSubscriptions,
} from '@dmad/core';
import {
  createTestDb,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  signature: string | string[] | undefined;
  event: string | string[] | undefined;
  body: string;
}

function startMockServer(
  handler: (req: IncomingMessage, body: string) => number,
): Promise<{ server: Server; url: string; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method,
        url: req.url,
        signature: req.headers['x-dmad-signature'],
        event: req.headers['x-dmad-event'],
        body,
      });
      res.writeHead(handler(req, body), { 'content-type': 'text/plain' });
      res.end('ok');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('mock server did not bind');
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}/hook`, requests });
    });
  });
}

describe('Webhook sender — signing', () => {
  it('signs the exact body bytes with HMAC-SHA256', () => {
    const body = '{"event":"alert.created"}';
    const expected =
      'sha256=' +
      createHmac('sha256', 'whsec_test').update(body, 'utf8').digest('hex');
    expect(signPayload('whsec_test', body)).toBe(expected);
  });
});

describe('Webhook sender — delivery and retries', () => {
  let servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
    servers = [];
  });

  it('delivers a signed JSON payload with the event header', async () => {
    const mock = await startMockServer(() => 200);
    servers.push(mock.server);
    const payload = { event_id: 'evt_1', hello: 'world' };
    const result = await deliverWebhook({
      url: mock.url,
      secret: 'whsec_test',
      event: 'alert.created',
      payload,
      baseDelayMs: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.status).toBe(200);
    expect(mock.requests).toHaveLength(1);
    const request = mock.requests[0] as CapturedRequest;
    expect(request.method).toBe('POST');
    expect(request.event).toBe('alert.created');
    expect(request.body).toBe(JSON.stringify(payload));
    expect(request.signature).toBe(signPayload('whsec_test', request.body));
  });

  it('retries 3 times on HTTP 500 (4 attempts total) and reports failure', async () => {
    const mock = await startMockServer(() => 500);
    servers.push(mock.server);
    const result = await deliverWebhook({
      url: mock.url,
      secret: 'whsec_test',
      event: 'alert.created',
      payload: { event_id: 'evt_1' },
      baseDelayMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(4);
    expect(result.status).toBe(500);
    expect(mock.requests).toHaveLength(4);
  });

  it('stops retrying once a later attempt succeeds', async () => {
    let calls = 0;
    const mock = await startMockServer(() => {
      calls += 1;
      return calls < 3 ? 500 : 200;
    });
    servers.push(mock.server);
    const result = await deliverWebhook({
      url: mock.url,
      secret: 'whsec_test',
      event: 'alert.created',
      payload: { event_id: 'evt_1' },
      baseDelayMs: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(3);
    expect(mock.requests).toHaveLength(3);
  });

  it('reports failure without attempts for an invalid URL', async () => {
    const result = await deliverWebhook({
      url: 'not a url',
      secret: 'whsec_test',
      event: 'alert.created',
      payload: {},
      baseDelayMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(0);
  });

  it('reports failure after retries when the host is unreachable', async () => {
    const result = await deliverWebhook({
      url: 'http://127.0.0.1:1/hook',
      secret: 'whsec_test',
      event: 'alert.created',
      payload: {},
      timeoutMs: 1000,
      maxAttempts: 2,
      baseDelayMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.error).toBeDefined();
  });
});

describe('Webhook events — subscription fan-out', () => {
  let tdb: TestDb;
  let servers: Server[] = [];

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(async () => {
    tdb.cleanup();
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
    servers = [];
  });

  function addSubscription(
    workspaceId: string,
    url: string,
    events: string[],
    active = 1,
  ): void {
    tdb.db
      .insert(webhookSubscriptions)
      .values({
        id: `wh_${Math.random().toString(36).slice(2, 10)}`,
        workspaceId,
        url,
        secretEncrypted: 'whsec_test',
        eventsJson: JSON.stringify(events),
        active,
      })
      .run();
  }

  it('delivers only to active subscriptions that list the event', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const wanted = await startMockServer(() => 200);
    const ignored = await startMockServer(() => 200);
    const inactive = await startMockServer(() => 200);
    servers.push(wanted.server, ignored.server, inactive.server);
    addSubscription(ws.id, wanted.url, ['alert.created']);
    addSubscription(ws.id, ignored.url, ['report.generated']);
    addSubscription(ws.id, inactive.url, ['alert.created'], 0);

    const outcomes = await emitWebhookEvent(
      tdb.db,
      ws.id,
      'alert.created',
      { alert_id: 'alt_1' },
      { baseDelayMs: 0, eventId: 'evt_fixed', timestamp: '2026-11-01T06:00:00Z' },
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.ok).toBe(true);
    expect(wanted.requests).toHaveLength(1);
    expect(ignored.requests).toHaveLength(0);
    expect(inactive.requests).toHaveLength(0);

    const request = wanted.requests[0] as CapturedRequest;
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body).toMatchObject({
      event_id: 'evt_fixed',
      event: 'alert.created',
      timestamp: '2026-11-01T06:00:00Z',
      workspace_id: ws.id,
      data_mode: 'real',
      data: { alert_id: 'alt_1' },
    });
    expect(request.signature).toBe(signPayload('whsec_test', request.body));
  });

  it('logs each delivery outcome and never throws on failure', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const mock = await startMockServer(() => 500);
    servers.push(mock.server);
    addSubscription(ws.id, mock.url, ['anomaly.detected']);

    const outcomes = await emitWebhookEvent(tdb.db, ws.id, 'anomaly.detected', {
      alert_id: 'alt_2',
    }, { baseDelayMs: 0 });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.ok).toBe(false);
    expect(outcomes[0]?.attempts).toBe(4);
    expect(mock.requests).toHaveLength(4);

    const entries = getActivityLog(tdb.db, { workspaceId: ws.id });
    expect(
      entries.some(
        (entry) =>
          entry.action === 'webhook.failed' &&
          entry.summary.includes('anomaly.detected'),
      ),
    ).toBe(true);
  });

  it('returns no outcomes when nothing subscribes', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const outcomes = await emitWebhookEvent(tdb.db, ws.id, 'alert.created', {});
    expect(outcomes).toHaveLength(0);
  });

  it('skips subscriptions with malformed events_json', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const mock = await startMockServer(() => 200);
    servers.push(mock.server);
    tdb.db
      .insert(webhookSubscriptions)
      .values({
        id: 'wh_broken',
        workspaceId: ws.id,
        url: mock.url,
        secretEncrypted: 'whsec_test',
        eventsJson: '{not json',
        active: 1,
      })
      .run();
    const outcomes = await emitWebhookEvent(tdb.db, ws.id, 'alert.created', {});
    expect(outcomes).toHaveLength(0);
    expect(mock.requests).toHaveLength(0);
  });

  it('uses the secret resolver when one is supplied', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const mock = await startMockServer(() => 200);
    servers.push(mock.server);
    addSubscription(ws.id, mock.url, ['alert.created']);
    await emitWebhookEvent(tdb.db, ws.id, 'alert.created', {}, {
      baseDelayMs: 0,
      secretResolver: () => 'whsec_resolved',
    });
    expect(mock.requests).toHaveLength(1);
    const request = mock.requests[0] as CapturedRequest;
    expect(request.signature).toBe(signPayload('whsec_resolved', request.body));
  });

  it('reads the stored secret verbatim by default (P11 encryption pending)', async () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    const mock = await startMockServer(() => 200);
    servers.push(mock.server);
    addSubscription(ws.id, mock.url, ['alert.created']);
    // Stored secret is 'whsec_test' (see addSubscription).
    await emitWebhookEvent(tdb.db, ws.id, 'alert.created', {}, { baseDelayMs: 0 });
    const request = mock.requests[0] as CapturedRequest;
    expect(request.signature).toBe(signPayload('whsec_test', request.body));
  });
});
