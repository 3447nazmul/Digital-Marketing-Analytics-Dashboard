/**
 * GET/POST /api/v1/ai/summary — plain-language weekly summary for a
 * workspace and date range (P5's generateWeeklySummary). No frozen
 * response schema exists; the shape is defined here and in
 * docs/api.md: { workspace_id, data_mode, date_range, summary,
 * ai_status, grounded_metrics }. AI narration happens only with
 * workspace consent + a working key; otherwise the deterministic
 * numbers-first text is returned with an honest ai_status (R21/R23).
 */
import { z } from 'zod';
import { generateWeeklySummary, isoDateSchema } from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  resolveGemini,
  validateQuery,
  type RouteDeps,
} from '../../../../../lib/http';

export const summaryBodySchema = z.object({
  workspace_id: z.string().min(1),
  week_start: isoDateSchema,
  week_end: isoDateSchema,
});

export async function handleAiSummary(
  req: Request,
  input: { workspace_id: string; week_start: string; week_end: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    requireWorkspaceAccess(db, auth, input.workspace_id, 'read', 'ai:read');
    const summary = await generateWeeklySummary(
      db,
      input.workspace_id,
      input.week_start,
      input.week_end,
      { gemini: resolveGemini(deps), actorId: auth.actorId },
    );
    return jsonResponse(summary);
  } catch (error) {
    return errorToResponse(error);
  }
}

