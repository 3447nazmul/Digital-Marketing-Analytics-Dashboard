/**
 * DELETE /api/v1/api-keys/[id] — revokes a key (hard delete; the
 * hash is gone, so the key stops working immediately). The workspace
 * is resolved from the stored row.
 */
import { eq } from 'drizzle-orm';
import { apiKeys } from '@dmad/core';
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


export async function handleRevokeApiKey(
  req: Request,
  params: { id: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const existing = db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.id, params.id))
      .get();
    if (existing === undefined) {
      throw new ApiError(404, 'not_found', 'API key not found');
    }
    requireWorkspaceAccess(
      db,
      auth,
      existing.workspaceId,
      'write',
      'api_keys:write',
    );
    db.delete(apiKeys).where(eq(apiKeys.id, params.id)).run();
    logApiMutation(
      db,
      auth,
      existing.workspaceId,
      'api_key.revoked',
      `API key "${existing.name}" revoked.`,
      { api_key_id: params.id },
    );
    return jsonResponse({ id: params.id, revoked: true });
  } catch (error) {
    return errorToResponse(error);
  }
}

