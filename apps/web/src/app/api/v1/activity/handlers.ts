/**
 * GET /api/v1/activity — append-only activity log for a workspace
 * (frozen activityQuerySchema / activityResponseSchema, P1's
 * getActivityLog). Newest first, limit clamped to 1–100 by the core
 * reader. Reading another workspace's log is forbidden (403) — logs
 * never leak across workspaces.
 */
import {
  activityQuerySchema,
  activityResponseSchema,
  getActivityLog,
} from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

export async function handleGetActivity(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(activityQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'activity:read',
    );
    const entries = getActivityLog(db, {
      workspaceId: query.workspace_id,
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.actor_type !== undefined
        ? { actorType: query.actor_type }
        : {}),
    });
    return jsonResponse(
      activityResponseSchema.parse({
        workspace_id: query.workspace_id,
        entries: entries.map((entry) => ({
          id: entry.id,
          actor_type: entry.actorType,
          actor_id: entry.actorId,
          action: entry.action,
          status: entry.status,
          summary: entry.summary,
          created_at: entry.createdAt,
        })),
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

