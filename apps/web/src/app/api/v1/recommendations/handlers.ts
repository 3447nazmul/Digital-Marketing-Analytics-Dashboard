/**
 * GET /api/v1/recommendations — draft/approved/rejected recommendations
 * for a workspace. Every item carries requires_owner_approval: true;
 * approval executes nothing (R14–R16). The decision endpoint is the
 * only path from draft to approved/rejected (POST
 * /api/v1/recommendations/[id]/decision).
 */
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import {
  recommendationSchema,
  recommendationStatusSchema,
  recommendations,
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

const listQuerySchema = z.object({
  workspace_id: z.string().min(1),
  status: recommendationStatusSchema.optional(),
});

export async function handleListRecommendations(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(listQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'recommendations:read',
    );
    const rows = db
      .select()
      .from(recommendations)
      .where(eq(recommendations.workspaceId, query.workspace_id))
      .orderBy(desc(recommendations.createdAt))
      .all()
      .filter(
        (row) => query.status === undefined || row.status === query.status,
      );
    const items = rows.map((row) => {
      const parsed = recommendationSchema.parse({
        id: row.id,
        workspace_id: row.workspaceId,
        title: row.title,
        rationale: row.rationale,
        action_type: row.actionType,
        expected_impact_score: row.expectedImpactScore,
        evidence_json: row.evidenceJson,
        status: row.status,
        decided_by: row.decidedBy,
        decided_at: row.decidedAt,
      });
      return {
        id: parsed.id,
        title: parsed.title,
        rationale: parsed.rationale,
        action_type: parsed.action_type,
        expected_impact_score: parsed.expected_impact_score,
        status: parsed.status,
        decided_by: parsed.decided_by,
        decided_at: parsed.decided_at,
        requires_owner_approval: true,
      };
    });
    return jsonResponse({
      workspace_id: query.workspace_id,
      recommendations: items,
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

