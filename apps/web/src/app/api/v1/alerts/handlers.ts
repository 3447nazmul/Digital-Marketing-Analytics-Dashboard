/**
 * GET /api/v1/alerts — list alerts for a workspace (frozen
 * alertsQuerySchema / alertsResponseSchema; P4's mapAlertRow maps
 * stored rows to the wire shape).
 * PATCH /api/v1/alerts — acknowledge/resolve an alert (frozen
 * alertPatchSchema, backed by P4's acknowledgeAlert/resolveAlert).
 * The alert's workspace is resolved from the stored row, so the body
 * needs no workspace_id; authorization is checked against that
 * workspace (write access required).
 */
import { desc, eq } from 'drizzle-orm';
import {
  alertPatchSchema,
  alertSchema,
  alerts,
  alertsQuerySchema,
  alertsResponseSchema,
  acknowledgeAlert,
  mapAlertRow,
  resolveAlert,
} from '@dmad/core';
import {
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

export async function handleListAlerts(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(alertsQuerySchema, req);
    requireWorkspaceAccess(db, auth, query.workspace_id, 'read', 'alerts:read');
    const rows = db
      .select()
      .from(alerts)
      .where(eq(alerts.workspaceId, query.workspace_id))
      .orderBy(desc(alerts.createdAt))
      .all()
      .filter(
        (row) => query.status === undefined || row.status === query.status,
      );
    const mapped = rows.map(mapAlertRow);
    return jsonResponse(
      alertsResponseSchema.parse({
        workspace_id: query.workspace_id,
        alerts: mapped.map((alert) => ({
          id: alert.id,
          type: alert.type,
          severity: alert.severity,
          kpi_key: alert.kpi_key,
          title: alert.title,
          observed_value: alert.observed_value,
          expected_value: alert.expected_value,
          status: alert.status,
          created_at: alert.created_at,
        })),
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handlePatchAlert(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = alertPatchSchema.parse(await parseJsonBody(req));
    const existing = db
      .select()
      .from(alerts)
      .where(eq(alerts.id, body.alert_id))
      .get();
    if (existing === undefined) {
      throw new ApiError(404, 'not_found', 'Alert not found');
    }
    requireWorkspaceAccess(
      db,
      auth,
      existing.workspaceId,
      'write',
      'alerts:write',
    );
    const updated =
      body.status === 'acknowledged'
        ? acknowledgeAlert(db, body.alert_id, auth.actorId)
        : resolveAlert(db, body.alert_id, auth.actorId);
    logApiMutation(
      db,
      auth,
      existing.workspaceId,
      `alert.${body.status}`,
      `Alert ${body.alert_id} ${body.status}.`,
      { alert_id: body.alert_id },
    );
    return jsonResponse({ alert: alertSchema.parse(updated) });
  } catch (error) {
    return errorToResponse(error);
  }
}

