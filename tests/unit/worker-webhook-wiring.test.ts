/**
 * Worker webhook wiring test (integration item A): the runner's
 * DEFAULT webhook emitter must decrypt a P7-encrypted (`wh1.`)
 * subscription secret before HMAC signing — the pre-fix default
 * signed with the stored ciphertext verbatim, which no receiver
 * could verify. Runs the real anomaly-scan job with NO injected
 * emitter against a local HTTP sink and verifies the received
 * signature against the PLAINTEXT secret.
 */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  encryptWebhookSecret,
  resolveWebhookEncryptionKey,
  webhookSubscriptions,
} from '@dmad/core';
import {
  createTestDb,
  seedAnomalyFixture,
  seedWorkspace,
  type TestDb as TestDbType,
} from '@dmad/test-utils';
import { FixedClock } from '../../apps/worker/src/clock';
import { createRunner } from '../../apps/worker/src/runner';

const PLAINTEXT_SECRET = 'whsec_wiring_proof';
const KEY_HEX = '0123456789abcdef'.repeat(4);

interface CapturedDelivery {
  event: string | undefined;
  signature: string | undefined;
  rawBody: string;
}

describe('worker default webhook emitter', () => {
  let tdb: TestDbType;
  let server: Server;
  let deliveries: CapturedDelivery[];
  let sinkUrl: string;
  let savedKey: string | undefined;

  beforeEach(async () => {
    savedKey = process.env.WEBHOOK_ENCRYPTION_KEY;
    process.env.WEBHOOK_ENCRYPTION_KEY = KEY_HEX;
    deliveries = [];
    server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        deliveries.push({
          event: req.headers['x-dmad-event'] as string | undefined,
          signature: req.headers['x-dmad-signature'] as string | undefined,
          rawBody: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    const port =
      typeof address === 'object' && address !== null ? address.port : 0;
    sinkUrl = `http://127.0.0.1:${port}/hook`;

    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedAnomalyFixture(tdb.db, 'ws_real', 0);
    const key = resolveWebhookEncryptionKey();
    tdb.db
      .insert(webhookSubscriptions)
      .values({
        id: 'wh_wiring',
        workspaceId: 'ws_real',
        url: sinkUrl,
        secretEncrypted: encryptWebhookSecret(PLAINTEXT_SECRET, key),
        eventsJson: JSON.stringify(['anomaly.detected', 'alert.created']),
        active: 1,
      })
      .run();
  });

  afterEach(async () => {
    tdb.cleanup();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (savedKey === undefined) {
      delete process.env.WEBHOOK_ENCRYPTION_KEY;
    } else {
      process.env.WEBHOOK_ENCRYPTION_KEY = savedKey;
    }
  });

  it('signs deliveries with the decrypted plaintext secret', async () => {
    const runner = createRunner(tdb.db, {
      clock: new FixedClock('2026-10-10T12:00:00Z'),
    });
    // No webhookEmitter option: the runner default must do the decrypting.
    const result = await runner.runJobNow('anomaly-scan', 'ws_real', {});
    expect(result.status).toBe('completed');
    expect(result.summary?.alerts_created).toBe(2);

    // Two alerts x two events each.
    expect(deliveries).toHaveLength(4);
    const events = deliveries.map((d) => d.event);
    expect(events).toContain('anomaly.detected');
    expect(events).toContain('alert.created');

    for (const delivery of deliveries) {
      expect(delivery.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
      const expected = `sha256=${createHmac('sha256', PLAINTEXT_SECRET)
        .update(delivery.rawBody, 'utf8')
        .digest('hex')}`;
      expect(delivery.signature).toBe(expected);
      // The old verbatim-ciphertext behaviour must NOT be what happened:
      // the signature must not verify against the stored blob.
      const row = tdb.db.$client
        .prepare(
          'SELECT secret_encrypted FROM webhook_subscriptions WHERE id = ?',
        )
        .get('wh_wiring') as { secret_encrypted: string };
      const verbatim = `sha256=${createHmac('sha256', row.secret_encrypted)
        .update(delivery.rawBody, 'utf8')
        .digest('hex')}`;
      expect(delivery.signature).not.toBe(verbatim);
    }
  });
});
