/**
 * GET /api/v1/anomalies — deterministic anomaly report (P4's
 * detectAnomalies, frozen anomaliesQuerySchema / anomalyReportSchema).
 * Read-only: no rows are written. An empty list means nothing crossed
 * the threshold — never a guess.
 */
import { anomaliesQuerySchema, detectAnomalies } from '@dmad/core';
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

export async function handleGetAnomalies(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(anomaliesQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'anomalies:read',
    );
    return jsonResponse(
      detectAnomalies(db, query.workspace_id, {
        ...(query.lookback_days !== undefined
          ? { lookbackDays: query.lookback_days }
          : {}),
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

