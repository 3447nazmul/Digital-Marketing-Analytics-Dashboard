/**
 * DELETE /api/v1/webhooks/[id] — deactivates a subscription
 * (active = 0, row kept for audit). The workspace is resolved from
 * the stored row; ?workspace_id is not required and is ignored.
 * Deactivation stops future deliveries immediately.
 */
import { eq } from 'drizzle-orm';
import { webhookSubscriptions } from '@dmad/core';
import {
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  jsonResponse,
  resolveDb,
  type RouteDeps,
} from '../../../../../lib/http';


export async function handleDeactivateWebhook(
  req: Request,
  params: { id: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const existing = db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, params.id))
      .get();
    if (existing === undefined) {
      throw new ApiError(404, 'not_found', 'Webhook subscription not found');
    }
    requireWorkspaceAccess(
      db,
      auth,
      existing.workspaceId,
      'write',
      'webhooks:write',
    );
    db.update(webhookSubscriptions)
      .set({ active: 0 })
      .where(eq(webhookSubscriptions.id, params.id))
      .run();
    logApiMutation(
      db,
      auth,
      existing.workspaceId,
      'webhook.deactivated',
      `Webhook subscription ${params.id} deactivated.`,
      { webhook_id: params.id },
    );
    return jsonResponse({ id: params.id, active: false });
  } catch (error) {
    return errorToResponse(error);
  }
}

