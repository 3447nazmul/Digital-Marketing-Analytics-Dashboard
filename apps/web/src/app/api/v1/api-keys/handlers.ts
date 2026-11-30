/**
 * GET /api/v1/api-keys — list API keys for a workspace (hashes never
 * returned, only the prefix).
 * POST /api/v1/api-keys — mint a key (owner write access; the raw
 * key is returned ONCE in the response and never stored — only its
 * SHA-256 hash). Keys are bound to exactly one workspace and carry
 * scopes; empty scopes mean unrestricted (P7 convention, documented
 * in docs/api.md).
 */
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { apiKeys, requireWorkspaceScope } from '@dmad/core';
import {
  createApiKeyRecord,
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

const listQuerySchema = z.object({ workspace_id: z.string().min(1) });

const createKeyBodySchema = z.object({
  workspace_id: z.string().min(1),
  name: z.string().min(1).max(100),
  scopes: z.array(z.string().min(1)).optional(),
});

function toKeyRow(row: typeof apiKeys.$inferSelect) {
  let scopes: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.scopesJson ?? '[]');
    if (Array.isArray(parsed)) {
      scopes = parsed.filter(
        (scope): scope is string => typeof scope === 'string',
      );
    }
  } catch {
    scopes = [];
  }
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    name: row.name,
    key_prefix: row.keyPrefix,
    scopes,
    last_used_at: row.lastUsedAt,
    created_at: row.createdAt,
  };
}

export async function handleListApiKeys(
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
      'api_keys:read',
    );
    const rows = db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, query.workspace_id))
      .orderBy(desc(apiKeys.createdAt))
      .all();
    return jsonResponse({
      workspace_id: query.workspace_id,
      api_keys: rows.map(toKeyRow),
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleCreateApiKey(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = createKeyBodySchema.parse(await parseJsonBody(req));
    requireWorkspaceAccess(
      db,
      auth,
      body.workspace_id,
      'write',
      'api_keys:write',
    );
    const scope = requireWorkspaceScope(db, body.workspace_id);
    const created = createApiKeyRecord(
      db,
      body.workspace_id,
      body.name,
      body.scopes ?? [],
    );
    const row = db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.id, created.id))
      .get();
    if (row === undefined) {
      throw new Error('API key row missing immediately after insert');
    }
    logApiMutation(
      db,
      auth,
      body.workspace_id,
      'api_key.created',
      `API key "${body.name}" created for ${scope.dataMode} workspace.`,
      { api_key_id: created.id, name: body.name },
    );
    return jsonResponse(
      {
        ...toKeyRow(row),
        key: created.key,
      },
      201,
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

