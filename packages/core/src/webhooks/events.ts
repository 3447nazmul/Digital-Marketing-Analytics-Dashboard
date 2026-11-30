/**
 * Typed outbound webhook event emission (plan sections 4–5.3).
 *
 * Loads the workspace's active subscriptions for one event, signs and
 * delivers the payload to each, and records every outcome in the
 * activity log (R17). Delivery itself lives in sender.ts; this module
 * owns subscription lookup, payload construction, and audit logging.
 *
 * Secret handling (known limitation, for P7/P11): the subscription
 * row stores its signing secret in `secret_encrypted`. No encryption
 * layer exists yet in v1, so the stored value is used verbatim as the
 * HMAC secret. P7 must store an encrypted secret here and P11's
 * credential store must supply decryption; until then, callers may
 * pass `secretResolver` to supply the plaintext secret per
 * subscription. Never log a secret.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import { webhookSubscriptions } from '../db/schema';
import {
  webhookPayloadSchema,
  type WebhookEvent,
  type WebhookPayload,
} from '../schemas/webhooks';
import { deliverWebhook, type WebhookDeliveryResult } from './sender';

export interface WebhookSubscriptionRecord {
  id: string;
  url: string | null;
  secretEncrypted: string | null;
  eventsJson: string | null;
}

/** Resolve the plaintext HMAC secret for a subscription row. */
export type SecretResolver = (
  subscription: WebhookSubscriptionRecord,
) => string;

export interface WebhookDeliveryOutcome extends WebhookDeliveryResult {
  subscriptionId: string;
  url: string;
}

export interface EmitWebhookEventOptions {
  /** Override the payload event id (tests / idempotency). */
  eventId?: string;
  /** Override the payload timestamp (tests). */
  timestamp?: string;
  /** Resolve the HMAC secret per subscription (P7/P11 decryption hook). */
  secretResolver?: SecretResolver;
  /** Delivery tuning, forwarded to the sender. */
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
}

/**
 * Emit one event to every active subscription of the workspace that
 * lists the event. Returns one outcome per attempted delivery; an
 * empty array means no subscription wanted the event. Never throws
 * for delivery failures — outcomes report them.
 */
export async function emitWebhookEvent(
  db: AppDatabase,
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
  options: EmitWebhookEventOptions = {},
): Promise<WebhookDeliveryOutcome[]> {
  const scope = requireWorkspaceScope(db, workspaceId);
  const payload: WebhookPayload = webhookPayloadSchema.parse({
    event_id: options.eventId ?? randomUUID(),
    event,
    timestamp: options.timestamp ?? new Date().toISOString(),
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    data,
  });

  const rows = db
    .select()
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.workspaceId, workspaceId),
        eq(webhookSubscriptions.active, 1),
      ),
    )
    .all();

  const outcomes: WebhookDeliveryOutcome[] = [];
  for (const row of rows) {
    const events = parseSubscribedEvents(row.eventsJson);
    if (!events.includes(event)) {
      continue;
    }
    if (row.url === null || row.url === '') {
      continue;
    }
    const secret =
      options.secretResolver !== undefined
        ? options.secretResolver({
            id: row.id,
            url: row.url,
            secretEncrypted: row.secretEncrypted,
            eventsJson: row.eventsJson,
          })
        : (row.secretEncrypted ?? '');
    const result = await deliverWebhook({
      url: row.url,
      secret,
      event,
      payload,
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
      ...(options.maxAttempts !== undefined
        ? { maxAttempts: options.maxAttempts }
        : {}),
      ...(options.baseDelayMs !== undefined
        ? { baseDelayMs: options.baseDelayMs }
        : {}),
    });
    logActivity(db, {
      workspaceId,
      actorType: 'autonomous_worker',
      actorId: 'webhook-dispatcher',
      action: result.ok ? 'webhook.delivered' : 'webhook.failed',
      status: result.ok ? 'success' : 'failed',
      summary:
        `Webhook ${event} to subscription ${row.id}: ` +
        (result.ok
          ? `delivered in ${result.attempts} attempt(s) (HTTP ${result.status ?? '?'})`
          : `failed after ${result.attempts} attempt(s)${result.error !== undefined ? `: ${result.error}` : ''}`),
      metadata: {
        subscriptionId: row.id,
        event,
        eventId: payload.event_id,
        attempts: result.attempts,
        status: result.status ?? null,
      },
    });
    outcomes.push({
      subscriptionId: row.id,
      url: row.url,
      ...result,
    });
  }
  return outcomes;
}

/** Parse a subscription's events_json; malformed content means no events. */
function parseSubscribedEvents(eventsJson: string | null): WebhookEvent[] {
  if (eventsJson === null || eventsJson === '') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(eventsJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (value): value is WebhookEvent => typeof value === 'string',
    ) as WebhookEvent[];
  } catch {
    return [];
  }
}
