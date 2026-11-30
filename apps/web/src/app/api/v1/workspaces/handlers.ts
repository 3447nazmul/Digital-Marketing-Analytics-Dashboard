/**
 * GET /api/v1/workspaces — workspaces visible to the caller.
 * POST /api/v1/workspaces — create a real workspace (owner sessions
 * only), or seed the deterministic demo workspace with { demo: true }.
 *
 * Demo workspaces are created ONLY through the demo flag (which runs
 * the P2 seeder) or the seeder itself — the frozen workspaceCreateSchema
 * carries no is_demo field, so API callers can never smuggle demo rows
 * into a real workspace or vice versa (R6).
 */
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  seedDemoWorkspace,
  workspaceCreateSchema,
  workspaceSchema,
  workspaceMembers,
  workspaces,
  type Workspace,
} from '@dmad/core';
import {
  getWorkspaceRow,
  isOwnerSession,
  logApiMutation,
  requireAuth,
  type WorkspaceRow,
} from '../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  type RouteDeps,
} from '../../../../lib/http';

const createBodySchema = workspaceCreateSchema.extend({
  /** When true, seed (or return) the deterministic demo workspace; other fields are ignored. */
  demo: z.boolean().optional(),
});

function toWorkspace(row: WorkspaceRow): Workspace {
  return workspaceSchema.parse({
    id: row.id,
    owner_id: row.ownerId,
    name: row.name,
    slug: row.slug,
    is_demo: row.isDemo === 1,
    currency: row.currency,
    timezone: row.timezone,
    monthly_budget_cents: row.monthlyBudgetCents,
    brand_logo_url: row.brandLogoUrl,
    brand_primary_hex: row.brandPrimaryHex,
    brand_accent_hex: row.brandAccentHex,
    ai_data_consent: row.aiDataConsent === 1,
    created_at: row.createdAt,
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
  );
}

export async function handleListWorkspaces(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    let rows: WorkspaceRow[];
    if (auth.kind === 'api_key') {
      const row = getWorkspaceRow(db, auth.workspaceId);
      rows = row === null ? [] : [row];
    } else {
      const owned = db
        .select()
        .from(workspaces)
        .where(eq(workspaces.ownerId, auth.userId))
        .all();
      const membered = db
        .select({ workspace: workspaces })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.userId, auth.userId))
        .all()
        .map((entry) => entry.workspace);
      const byId = new Map<string, WorkspaceRow>();
      for (const row of [...owned, ...membered]) {
        byId.set(row.id, row);
      }
      rows = [...byId.values()];
    }
    return jsonResponse({ workspaces: rows.map(toWorkspace) });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleCreateWorkspace(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    if (!isOwnerSession(auth)) {
      throw new ApiError(
        403,
        'forbidden',
        'Only owner sessions can create workspaces',
      );
    }
    const body = createBodySchema.parse(await parseJsonBody(req));
    if (body.demo === true) {
      const result = seedDemoWorkspace(db, auth.actorId);
      const row = getWorkspaceRow(db, result.workspaceId);
      if (row === null) {
        throw new ApiError(
          500,
          'internal_error',
          'Demo seeding did not persist',
        );
      }
      return jsonResponse(
        { workspace: toWorkspace(row) },
        result.seeded ? 201 : 200,
      );
    }
    const { demo: _demo, ...create } = body;
    void _demo;
    let row: WorkspaceRow;
    try {
      row = db
        .insert(workspaces)
        .values({
          ownerId: auth.actorId,
          name: create.name,
          slug: create.slug,
          currency: create.currency ?? 'USD',
          timezone: create.timezone ?? 'UTC',
          monthlyBudgetCents: create.monthly_budget_cents ?? null,
          brandLogoUrl: create.brand_logo_url ?? null,
          brandPrimaryHex: create.brand_primary_hex ?? null,
          brandAccentHex: create.brand_accent_hex ?? null,
        })
        .returning()
        .get();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError(
          409,
          'conflict',
          'A workspace already uses this slug',
        );
      }
      throw error;
    }
    db.insert(workspaceMembers)
      .values({ workspaceId: row.id, userId: auth.actorId, role: 'owner' })
      .run();
    logApiMutation(
      db,
      auth,
      row.id,
      'workspace.created',
      `Workspace "${row.name}" created.`,
    );
    return jsonResponse({ workspace: toWorkspace(row) }, 201);
  } catch (error) {
    return errorToResponse(error);
  }
}

