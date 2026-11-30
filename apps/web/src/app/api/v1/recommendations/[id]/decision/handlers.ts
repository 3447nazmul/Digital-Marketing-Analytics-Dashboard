/**
 * POST /api/v1/recommendations/[id]/decision — approve or reject a
 * draft (frozen recommendationDecisionSchema, backed by P5's
 * recordDecision). Approval does NOT execute anything (R14–R16): it
 * only records the owner's decision. Deciding an already-decided
 * recommendation returns 409.
 */
import { eq } from 'drizzle-orm';
import {
  recommendationDecisionSchema,
  recommendations,
  recordDecision,
} from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  type RouteDeps,
} from '../../../../../../lib/http';


export async function handleRecommendationDecision(
  req: Request,
  params: { id: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = recommendationDecisionSchema.parse(await parseJsonBody(req));
    const existing = db
      .select()
      .from(recommendations)
      .where(eq(recommendations.id, params.id))
      .get();
    if (existing === undefined) {
      throw new ApiError(404, 'not_found', 'Recommendation not found');
    }
    requireWorkspaceAccess(
      db,
      auth,
      existing.workspaceId,
      'write',
      'recommendations:write',
    );
    const updated = recordDecision(
      db,
      params.id,
      body.decision,
      auth.actorId,
      body.note,
    );
    return jsonResponse({
      id: updated.id,
      status: updated.status,
      decided_at: updated.decided_at,
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

