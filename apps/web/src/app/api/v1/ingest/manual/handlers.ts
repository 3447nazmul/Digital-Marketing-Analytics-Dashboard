/**
 * POST /api/v1/ingest/manual — hand-entered metrics (frozen
 * manualEntryRequestSchema). Response is the frozen
 * importBatchResultSchema shape (201). Unknown metric names are
 * accepted as custom diagnostics; known names must use their
 * canonical unit (P2's ManualEntryValidationError -> 400).
 */
import {
  importBatchResultSchema,
  ingestManualEntry,
  manualEntryRequestSchema,
} from '@dmad/core';
import {
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  type RouteDeps,
} from '../../../../../lib/http';

export async function handleIngestManual(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = manualEntryRequestSchema.parse(await parseJsonBody(req));
    requireWorkspaceAccess(db, auth, body.workspace_id, 'write', 'ingest:write');
    const result = ingestManualEntry(
      db,
      body.workspace_id,
      {
        channel: body.channel,
        metric_date: body.metric_date,
        metrics: body.metrics,
        ...(body.campaign_id !== undefined
          ? { campaign_id: body.campaign_id }
          : {}),
      },
      auth.actorId,
    );
    logApiMutation(
      db,
      auth,
      body.workspace_id,
      'data.ingested',
      `Manual entry for ${body.metric_date}: ${result.rows_inserted} rows.`,
      { batch_id: result.batch_id, channel: body.channel },
    );
    return jsonResponse(
      importBatchResultSchema.parse({
        batch_id: result.batch_id,
        rows_inserted: result.rows_inserted,
        rows_rejected: result.rows_rejected,
        date_min: result.date_min,
        date_max: result.date_max,
      }),
      201,
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

