/**
 * GET /api/v1/reports — list stored report snapshots for a workspace.
 * POST /api/v1/reports — generate a snapshot (frozen
 * reportCreateSchema / reportCreateResponseSchema, P6's
 * generateReportSnapshot). `format: pdf` additionally renders a
 * branded PDF when a Chromium browser is available; when rendering
 * fails the snapshot is still returned with pdf_url omitted (never a
 * fabricated link). A share token is minted for the client portal
 * (sha256 stored, raw token returned once, 30-day expiry).
 */
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import {
  generateReportSnapshot,
  generateWeeklySummary,
  reportCreateSchema,
  reportCreateResponseSchema,
  reports,
  requireWorkspaceScope,
} from '@dmad/core';
import { renderReportPdf } from '@dmad/core';
import {
  getWorkspaceRow,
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
  resolveGemini,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

const listQuerySchema = z.object({
  workspace_id: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function aiStatusForRow(row: typeof reports.$inferSelect): string {
  return row.aiSummary !== null ? 'generated' : 'skipped';
}

export async function handleListReports(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(listQuerySchema, req);
    requireWorkspaceAccess(db, auth, query.workspace_id, 'read', 'reports:read');
    const rows = db
      .select()
      .from(reports)
      .where(eq(reports.workspaceId, query.workspace_id))
      .orderBy(desc(reports.createdAt))
      .all()
      .slice(0, query.limit ?? 50);
    return jsonResponse({
      workspace_id: query.workspace_id,
      reports: rows.map((row) => ({
        id: row.id,
        workspace_id: row.workspaceId,
        title: row.title,
        period_start: row.periodStart,
        period_end: row.periodEnd,
        ai_status: aiStatusForRow(row),
        pdf_url:
          row.pdfPath !== null
            ? `/api/v1/reports/${row.id}/download`
            : undefined,
        created_by: row.createdBy,
        created_at: row.createdAt,
      })),
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleCreateReport(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = reportCreateSchema.parse(await parseJsonBody(req));
    requireWorkspaceAccess(db, auth, body.workspace_id, 'write', 'reports:write');
    const workspace = getWorkspaceRow(db, body.workspace_id);
    if (workspace === null) {
      throw new ApiError(404, 'not_found', 'Workspace not found');
    }
    const scope = requireWorkspaceScope(db, body.workspace_id);

    let aiSummary: string | null = null;
    if (body.include_ai_summary === true) {
      try {
        const summary = await generateWeeklySummary(
          db,
          body.workspace_id,
          body.period_start,
          body.period_end,
          { gemini: resolveGemini(deps), actorId: auth.actorId },
        );
        aiSummary = summary.summary;
      } catch {
        // The report itself is the artifact; AI narration degrades to
        // the deterministic fallback instead of failing the request.
        aiSummary = null;
      }
    }

    const snapshot = generateReportSnapshot(
      db,
      body.workspace_id,
      body.period_start,
      body.period_end,
      body.include_ai_summary ?? false,
      {
        ...(aiSummary !== null ? { aiSummary } : {}),
        createdBy: 'user',
        actorId: auth.actorId,
      },
    );

    let pdfUrl: string | undefined;
    if (body.format === 'pdf') {
      try {
        await renderReportPdf(db, snapshot.id, {
          ...(deps?.browserFactory !== undefined
            ? { browserFactory: deps.browserFactory }
            : {}),
        });
        pdfUrl = `/api/v1/reports/${snapshot.id}/download`;
      } catch {
        // Rendering needs Chromium (P6 REQUIRED-DEPS). The snapshot
        // still exists; no pdf_url is advertised.
      }
    }

    const shareToken = randomBytes(32).toString('hex');
    const shareExpiresAt = new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    db.update(reports)
      .set({
        shareTokenHash: createHash('sha256').update(shareToken).digest('hex'),
        shareExpiresAt,
      })
      .where(eq(reports.id, snapshot.id))
      .run();

    logApiMutation(
      db,
      auth,
      body.workspace_id,
      'report.generated',
      `Report generated for ${body.period_start} to ${body.period_end}.`,
      { report_id: snapshot.id, format: body.format ?? 'json' },
    );
    return jsonResponse(
      reportCreateResponseSchema.parse({
        report_id: snapshot.id,
        workspace_id: body.workspace_id,
        data_mode: scope.dataMode,
        ai_status: snapshot.aiStatus,
        ...(pdfUrl !== undefined ? { pdf_url: pdfUrl } : {}),
        share_url: `/portal/${workspace.slug}?token=${shareToken}`,
      }),
      201,
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

