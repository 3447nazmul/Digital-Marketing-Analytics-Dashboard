/**
 * GET /api/v1/kpis — Owner Overview (exactly 8 KPIs, R1) or one
 * channel report, via the frozen kpisQuerySchema. The response is the
 * frozen kpiOverviewResponseSchema / channelReportSchema shape
 * verbatim from the P3 engines, including data_mode and provenance
 * (R6, R10). `channel=crm_revenue` is rejected by the frozen query
 * schema (overview + the 6 named channels only); use
 * /api/v1/channels/crm_revenue for the CRM roll-up.
 */
import {
  getChannelReport,
  getOverviewKpis,
  kpisQuerySchema,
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

export async function handleGetKpis(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(kpisQuerySchema, req);
    requireWorkspaceAccess(db, auth, query.workspace_id, 'read', 'kpis:read');
    const range = {
      start_date: query.start_date,
      end_date: query.end_date,
    };
    if (query.channel === undefined || query.channel === 'overview') {
      return jsonResponse(getOverviewKpis(db, query.workspace_id, range));
    }
    return jsonResponse(
      getChannelReport(db, query.workspace_id, query.channel, range),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

