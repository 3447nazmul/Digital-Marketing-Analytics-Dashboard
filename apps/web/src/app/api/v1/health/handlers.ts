/**
 * GET /api/v1/health — database + AI quota status (frozen
 * healthResponseSchema). Authenticated like every /api/v1 endpoint.
 *
 * gemini_quota is always "unknown": the quota is never probed with a
 * live call just to fill in a status badge — probing would spend
 * quota. The first real AI call reports its own status honestly
 * (R21); until then the dashboard must not claim "ok" or "exhausted".
 */
import {
  getDefaultGeminiClient,
  healthResponseSchema,
} from '@dmad/core';
import { requireAuth } from '../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  resolveDb,
  type RouteDeps,
} from '../../../../lib/http';

export async function handleGetHealth(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    requireAuth(db, req);
    let database: 'connected' | 'error' = 'connected';
    try {
      db.$client.prepare('SELECT 1 AS ok').get();
    } catch {
      database = 'error';
    }
    return jsonResponse(
      healthResponseSchema.parse({
        status: 'ok',
        database,
        gemini_configured: getDefaultGeminiClient().configured,
        gemini_quota: 'unknown',
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

