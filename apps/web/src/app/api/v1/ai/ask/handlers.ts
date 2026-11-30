/**
 * POST /api/v1/ai/ask — plain-language Q&A grounded strictly in
 * workspace data (P5's answerQuestion, frozen aiAskRequestSchema /
 * aiAskResponseSchema). start_date/end_date must be given together or
 * not at all; otherwise the default range (latest imported data) is
 * used. The question never reaches the database except through P5's
 * fixed intent planner.
 */
import {
  aiAskRequestSchema,
  answerQuestion,
} from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../lib/auth';
import {
  badRequest,
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  resolveGemini,
  type RouteDeps,
} from '../../../../../lib/http';

export async function handleAiAsk(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = aiAskRequestSchema.parse(await parseJsonBody(req));
    const hasStart = body.start_date !== undefined;
    const hasEnd = body.end_date !== undefined;
    if (hasStart !== hasEnd) {
      throw badRequest(
        'start_date and end_date must be provided together or not at all',
      );
    }
    requireWorkspaceAccess(db, auth, body.workspace_id, 'read', 'ai:read');
    const answer = await answerQuestion(
      db,
      body.workspace_id,
      body.question,
      hasStart && hasEnd
        ? {
            start_date: body.start_date as string,
            end_date: body.end_date as string,
          }
        : undefined,
      { gemini: resolveGemini(deps), actorId: auth.actorId },
    );
    return jsonResponse(answer);
  } catch (error) {
    return errorToResponse(error);
  }
}

