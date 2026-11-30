/**
 * GET /api/v1/webhooks — list subscriptions for a workspace. The
 * signing secret is NEVER returned (it is shown once at creation).
 * DELETE /api/v1/webhooks/[id] — deactivate (soft-delete: active = 0).
 * Subscriptions that fire get their payloads signed with the stored
 * secret; P9 must resolve it through the createSecretResolver hook
 * (see lib/secrets.ts) so ciphertext is never signed verbatim.
 */
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import {
  webhookEventSchema,
  webhookSubscriptionCreateSchema,
  webhookSubscriptionSchema,
  webhookSubscriptions,
} from '@dmad/core';
import {
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../lib/auth';
import {
  encryptWebhookSecret,
  resolveWebhookEncryptionKey,
} from '../../../../lib/secrets';
import {
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

const listQuerySchema = z.object({ workspace_id: z.string().min(1) });

function toSubscription(row: typeof webhookSubscriptions.$inferSelect) {
  let events: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.eventsJson ?? '[]');
    if (Array.isArray(parsed)) {
      events = parsed.filter(
        (event): event is string => typeof event === 'string',
      );
    }
  } catch {
    events = [];
  }
  return webhookSubscriptionSchema.parse({
    id: row.id,
    workspace_id: row.workspaceId,
    url: row.url,
    events: events.filter(
      (event) => webhookEventSchema.safeParse(event).success,
    ),
    active: row.active === 1,
    created_at: row.createdAt,
  });
}

export async function handleListWebhooks(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(listQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'webhooks:read',
    );
    const rows = db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.workspaceId, query.workspace_id))
      .orderBy(desc(webhookSubscriptions.createdAt))
      .all();
    return jsonResponse({
      workspace_id: query.workspace_id,
      webhooks: rows.map(toSubscription),
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleCreateWebhook(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = webhookSubscriptionCreateSchema.parse(
      await parseJsonBody(req),
    );
    requireWorkspaceAccess(
      db,
      auth,
      body.workspace_id,
      'write',
      'webhooks:write',
    );
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const encryptionKey = resolveWebhookEncryptionKey();
    const encrypted = encryptWebhookSecret(secret, encryptionKey);
    const row = db
      .insert(webhookSubscriptions)
      .values({
        workspaceId: body.workspace_id,
        url: body.url,
        secretEncrypted: encrypted,
        eventsJson: JSON.stringify(body.events),
        active: 1,
      })
      .returning()
      .get();
    logApiMutation(
      db,
      auth,
      body.workspace_id,
      'webhook.created',
      `Webhook subscription created for ${body.url}.`,
      { webhook_id: row.id },
    );
    return jsonResponse(
      {
        ...toSubscription(row),
        signing_secret: secret,
      },
      201,
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

