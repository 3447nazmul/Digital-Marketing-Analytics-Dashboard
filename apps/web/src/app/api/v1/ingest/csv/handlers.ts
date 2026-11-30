/**
 * POST /api/v1/ingest/csv — multipart/form-data upload: fields
 * workspace_id, channel, and file. Response is the frozen
 * importBatchResultSchema shape (201). Row-level rejections surface
 * as a 400 with the first 20 rejected lines (P2's CsvImportRejectedError
 * mapping in lib/http.ts); structural file problems surface as 400 via
 * CsvFileError. Nothing is written when the whole file is rejected.
 */
import {
  channelSchema,
  importBatchResultSchema,
  ingestCsv,
} from '@dmad/core';
import {
  logApiMutation,
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  badRequest,
  errorToResponse,
  jsonResponse,
  resolveDb,
  type RouteDeps,
} from '../../../../../lib/http';

export async function handleIngestCsv(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw badRequest('Request body must be multipart/form-data');
    }
    const workspaceId = form.get('workspace_id');
    const channelRaw = form.get('channel');
    const file = form.get('file');
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw badRequest('Form field workspace_id is required');
    }
    if (typeof channelRaw !== 'string' || channelRaw === '') {
      throw badRequest('Form field channel is required');
    }
    const channel = channelSchema.parse(channelRaw);
    if (
      typeof file !== 'object' ||
      file === null ||
      typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== 'function'
    ) {
      throw badRequest('Form field file is required');
    }
    requireWorkspaceAccess(db, auth, workspaceId, 'write', 'ingest:write');
    const buffer = Buffer.from(
      await (file as unknown as Blob).arrayBuffer(),
    );
    const filename =
      typeof (file as { name?: unknown }).name === 'string' &&
      (file as { name: string }).name !== ''
        ? (file as { name: string }).name
        : 'upload.csv';
    const result = ingestCsv(
      db,
      workspaceId,
      channel,
      buffer,
      filename,
      auth.actorId,
    );
    logApiMutation(
      db,
      auth,
      workspaceId,
      'data.ingested',
      `CSV ${filename} imported: ${result.rows_inserted} rows, ${result.rows_rejected} rejected.`,
      { batch_id: result.batch_id, channel, filename },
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

