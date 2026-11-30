/**
 * POST /api/v1/workspaces/[id]/members — grant a user access to a
 * workspace (owner write access only). Body: { user_id, role } where
 * role is "owner" or "client_viewer". Upserts: an existing membership
 * has its role updated instead of duplicating the row.
 */
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { workspaceMembers } from '@dmad/core';
import {
  getUserById,
  logApiMutation,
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

const memberBodySchema = z.object({
  user_id: z.string().min(1),
  role: z.enum(['owner', 'client_viewer']),
});


export async function handleAddMember(
  req: Request,
  params: { id: string },
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const workspace = requireWorkspaceAccess(db, auth, params.id, 'write');
    const body = memberBodySchema.parse(await parseJsonBody(req));
    const user = getUserById(db, body.user_id);
    if (user === null) {
      throw new ApiError(404, 'not_found', 'User not found');
    }
    const existing = db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspace.id),
          eq(workspaceMembers.userId, body.user_id),
        ),
      )
      .get();
    if (existing !== undefined) {
      db.update(workspaceMembers)
        .set({ role: body.role })
        .where(eq(workspaceMembers.id, existing.id))
        .run();
    } else {
      db.insert(workspaceMembers)
        .values({
          workspaceId: workspace.id,
          userId: body.user_id,
          role: body.role,
        })
        .run();
    }
    logApiMutation(
      db,
      auth,
      workspace.id,
      'workspace.member_added',
      `User ${user.email} granted ${body.role} access.`,
      { user_id: body.user_id, role: body.role },
    );
    return jsonResponse({
      workspace_id: workspace.id,
      user_id: body.user_id,
      role: body.role,
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

