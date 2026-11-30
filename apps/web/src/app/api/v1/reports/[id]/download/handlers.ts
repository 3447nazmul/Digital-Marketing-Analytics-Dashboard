/**
 * GET /api/v1/reports/[id]/download — serves the rendered PDF for a
 * report. The path is taken from the stored row (never from the
 * request), so no traversal vector exists; a missing or unreadable
 * file returns 404. Authorization is checked against the report's
 * workspace before any file is read.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { eq } from 'drizzle-orm';
import { reports } from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  resolveDb,
  type RouteDeps,
} from '../../../../../../lib/http';


export async function handleDownloadReport(
  req: Request,
  params: { id: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const row = db
      .select()
      .from(reports)
      .where(eq(reports.id, params.id))
      .get();
    if (row === undefined) {
      throw new ApiError(404, 'not_found', 'Report not found');
    }
    requireWorkspaceAccess(db, auth, row.workspaceId, 'read', 'reports:read');
    if (row.pdfPath === null) {
      throw new ApiError(404, 'not_found', 'No PDF rendered for this report');
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(row.pdfPath);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === 'ENOENT') {
        throw new ApiError(404, 'not_found', 'PDF file not found');
      }
      throw error;
    }
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${basename(row.pdfPath)}"`,
        'Content-Length': String(bytes.length),
      },
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

