/**
 * GET /api/v1/goals — list goals for a workspace.
 * POST /api/v1/goals — create a goal (frozen goalCreateSchema, 201).
 * PATCH /api/v1/goals — activate/deactivate a goal
 *   ({ goal_id, active }) — no frozen patch schema exists; this shape
 *   is defined here and in docs/api.md.
 */
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  goalCreateSchema,
  goalSchema,
  goals,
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

const goalsQuerySchema = z.object({ workspace_id: z.string().min(1) });

const goalPatchSchema = z.object({
  goal_id: z.string().min(1),
  active: z.boolean(),
});

function toGoal(row: typeof goals.$inferSelect) {
  return goalSchema.parse({
    workspace_id: row.workspaceId,
    channel: row.channel,
    kpi_key: row.kpiKey,
    operator: row.operator,
    target_value: row.targetValue,
    period: row.period,
    id: row.id,
    active: row.active === 1,
  });
}

export async function handleListGoals(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(goalsQuerySchema, req);
    requireWorkspaceAccess(db, auth, query.workspace_id, 'read', 'goals:read');
    const rows = db
      .select()
      .from(goals)
      .where(eq(goals.workspaceId, query.workspace_id))
      .all();
    return jsonResponse({ workspace_id: query.workspace_id, goals: rows.map(toGoal) });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleCreateGoal(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = goalCreateSchema.parse(await parseJsonBody(req));
    requireWorkspaceAccess(db, auth, body.workspace_id, 'write', 'goals:write');
    const row = db
      .insert(goals)
      .values({
        workspaceId: body.workspace_id,
        channel: body.channel ?? null,
        kpiKey: body.kpi_key,
        operator: body.operator,
        targetValue: body.target_value,
        period: body.period,
        active: 1,
      })
      .returning()
      .get();
    logApiMutation(
      db,
      auth,
      body.workspace_id,
      'goal.created',
      `Goal created: ${body.kpi_key} ${body.operator} ${body.target_value}.`,
      { goal_id: row.id },
    );
    return jsonResponse({ goal: toGoal(row) }, 201);
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handlePatchGoal(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const body = goalPatchSchema.parse(await parseJsonBody(req));
    const existing = db
      .select()
      .from(goals)
      .where(eq(goals.id, body.goal_id))
      .get();
    if (existing === undefined) {
      throw new ApiError(404, 'not_found', 'Goal not found');
    }
    requireWorkspaceAccess(
      db,
      auth,
      existing.workspaceId,
      'write',
      'goals:write',
    );
    const row = db
      .update(goals)
      .set({ active: body.active ? 1 : 0 })
      .where(eq(goals.id, body.goal_id))
      .returning()
      .get();
    logApiMutation(
      db,
      auth,
      existing.workspaceId,
      body.active ? 'goal.activated' : 'goal.deactivated',
      `Goal ${body.goal_id} ${body.active ? 'activated' : 'deactivated'}.`,
      { goal_id: body.goal_id },
    );
    return jsonResponse({ goal: toGoal(row) });
  } catch (error) {
    return errorToResponse(error);
  }
}

