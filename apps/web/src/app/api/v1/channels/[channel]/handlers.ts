/**
 * GET /api/v1/channels/[channel] — per-channel report (KPIs +
 * diagnostics, vanity signals never promoted, R8/R9). The channel
 * comes from the URL path segment and is validated against the frozen
 * channelSchema, which includes crm_revenue.
 */
import { channelSchema, getChannelReport, workspaceDateQuerySchema } from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../../lib/http';


export async function handleGetChannel(
  req: Request,
  params: { channel: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const channel = channelSchema.parse(params.channel);
    const query = validateQuery(workspaceDateQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'channels:read',
    );
    return jsonResponse(
      getChannelReport(db, query.workspace_id, channel, {
        start_date: query.start_date,
        end_date: query.end_date,
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

