/**
 * Server-only workspace data access (P8).
 *
 * SERVER ONLY — imports @dmad/core (better-sqlite3). Never import this
 * module from a client component; client code talks to the server
 * through server actions (actions.ts) and serializable props only.
 *
 * Auth note (honest scoping): P7 (Better Auth + RBAC) does not exist
 * yet, so pages resolve the workspace from the ?workspace= query param
 * and fall back to the earliest-created workspace. There is no login
 * and no per-user scoping in this layer; P7 replaces the resolver with
 * session scoping. Nothing here claims an identity it does not have:
 * mutations record actor 'web-ui' until P7 supplies real sessions.
 */
import { desc, eq, sql } from 'drizzle-orm';
import {
  alerts,
  dataSources,
  getActivityLog,
  getDb,
  goals,
  importBatches,
  mapAlertRow,
  recommendations,
  recommendationSchema,
  reports,
  runMigrations,
  users,
  workspaces,
  type ActivityLogEntry,
  type Alert,
  type AppDatabase,
  type Recommendation,
} from '@dmad/core';
import { addDays } from './helpers';

export type WorkspaceRow = typeof workspaces.$inferSelect;

let migrationsApplied = false;

/**
 * Process database handle with migrations applied exactly once per
 * process (runMigrations is idempotent, so a reset flag is harmless).
 * Creates data/dashboard.db on first use (see DMAD_DATABASE_PATH).
 */
export function ensureDb(): AppDatabase {
  const db = getDb();
  if (!migrationsApplied) {
    runMigrations(db);
    migrationsApplied = true;
  }
  return db;
}

/** All workspaces, oldest first (stable default ordering everywhere). */
export function listWorkspaces(db: AppDatabase): WorkspaceRow[] {
  return db.select().from(workspaces).orderBy(workspaces.createdAt).all();
}

/** One workspace row by id, or null. */
export function readWorkspaceRow(
  db: AppDatabase,
  workspaceId: string,
): WorkspaceRow | null {
  return (
    db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .get() ?? null
  );
}

/** One workspace row by slug, or null (client portal lookup). */
export function readWorkspaceBySlug(
  db: AppDatabase,
  slug: string,
): WorkspaceRow | null {
  return (
    db.select().from(workspaces).where(eq(workspaces.slug, slug)).get() ??
    null
  );
}

export interface ResolvedWorkspace {
  /** The workspace the page shows, or null when none exists yet. */
  workspace: WorkspaceRow | null;
  /** Every workspace, for the switcher. */
  workspaces: WorkspaceRow[];
}

/**
 * Resolve the ?workspace= param: the requested workspace when it
 * exists, otherwise the earliest-created workspace, otherwise null.
 * The fallback is deterministic so the nav and the pages agree.
 */
export function resolveWorkspace(
  db: AppDatabase,
  requestedId: string | undefined,
): ResolvedWorkspace {
  const all = listWorkspaces(db);
  if (requestedId !== undefined) {
    const found = all.find((row) => row.id === requestedId);
    if (found !== undefined) {
      return { workspace: found, workspaces: all };
    }
  }
  return { workspace: all[0] ?? null, workspaces: all };
}

/**
 * Default date range: the 30 days ending on the latest imported date
 * for the workspace, or the 30 days ending today when nothing has been
 * imported yet. Scoped to the workspace AND its demo flag (R6).
 */
export function defaultDateRange(
  db: AppDatabase,
  workspaceId: string,
): { startDate: string; endDate: string } {
  const row = db
    .select({ isDemo: workspaces.isDemo })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (row === undefined) {
    throw new Error(`workspace not found: ${workspaceId}`);
  }
  const latest = db.$client
    .prepare(
      'SELECT MAX(metric_date) AS latest FROM daily_metrics ' +
        'WHERE workspace_id = ? AND is_demo = ?',
    )
    .get(workspaceId, row.isDemo) as { latest: string | null };
  const endDate = latest.latest ?? new Date().toISOString().slice(0, 10);
  return { startDate: addDays(endDate, -29), endDate };
}

/**
 * Pre-auth bootstrap owner (P7 follow-up): the frozen schema requires
 * every workspace to reference a users row, and the demo seeder
 * requires an owner id. Creates exactly one clearly-labelled local
 * placeholder owner when no owner-role user exists. Never used for
 * login; Better Auth replaces it.
 */
export function ensureLocalOwner(db: AppDatabase): string {
  const existing = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'owner'))
    .orderBy(users.createdAt)
    .get();
  if (existing !== undefined) {
    return existing.id;
  }
  const inserted = db
    .insert(users)
    .values({
      email: 'local-owner@dmad.local',
      name: 'Local Owner (pre-auth placeholder)',
      role: 'owner',
    })
    .returning({ id: users.id })
    .get();
  return inserted.id;
}

/** Active goals for a workspace, oldest first. */
export function readGoals(db: AppDatabase, workspaceId: string) {
  return db
    .select()
    .from(goals)
    .where(eq(goals.workspaceId, workspaceId))
    .orderBy(goals.createdAt)
    .all();
}

/** Alerts for a workspace, newest first (max 100), wire-validated. */
export function readAlerts(db: AppDatabase, workspaceId: string): Alert[] {
  const rows = db
    .select()
    .from(alerts)
    .where(eq(alerts.workspaceId, workspaceId))
    .orderBy(desc(alerts.createdAt), desc(sql`rowid`))
    .limit(100)
    .all();
  return rows.map((row) => mapAlertRow(row));
}

/** Open (open/acknowledged) alerts keyed by kpi_key, for R27 badges. */
export function readOpenAlertsByKey(
  db: AppDatabase,
  workspaceId: string,
): Map<string, Alert> {
  const open = readAlerts(db, workspaceId).filter(
    (alert) => alert.status === 'open' || alert.status === 'acknowledged',
  );
  const byKey = new Map<string, Alert>();
  for (const alert of open) {
    if (!byKey.has(alert.kpi_key)) {
      byKey.set(alert.kpi_key, alert);
    }
  }
  return byKey;
}

/** Recommendations for a workspace, newest first, wire-validated. */
export function readRecommendations(
  db: AppDatabase,
  workspaceId: string,
): Recommendation[] {
  const rows = db
    .select()
    .from(recommendations)
    .where(eq(recommendations.workspaceId, workspaceId))
    .orderBy(desc(recommendations.createdAt), desc(sql`rowid`))
    .limit(100)
    .all();
  return rows.map((row) =>
    recommendationSchema.parse({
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
    }),
  );
}

/** Reports for a workspace, newest first (max 100). */
export function readReports(db: AppDatabase, workspaceId: string) {
  return db
    .select()
    .from(reports)
    .where(eq(reports.workspaceId, workspaceId))
    .orderBy(desc(reports.createdAt), desc(sql`rowid`))
    .limit(100)
    .all();
}

/** Import history for a workspace, newest first (max 100). */
export function readImportBatches(db: AppDatabase, workspaceId: string) {
  return db
    .select()
    .from(importBatches)
    .where(eq(importBatches.workspaceId, workspaceId))
    .orderBy(desc(importBatches.importedAt), desc(sql`rowid`))
    .limit(100)
    .all();
}

/** Data sources for a workspace, oldest first. */
export function readDataSources(db: AppDatabase, workspaceId: string) {
  return db
    .select()
    .from(dataSources)
    .where(eq(dataSources.workspaceId, workspaceId))
    .orderBy(dataSources.id)
    .all();
}

/** Activity log entries for a workspace (core logger, clamped 1–100). */
export function readActivity(
  db: AppDatabase,
  workspaceId: string,
  limit: number,
  actorType?: 'user' | 'autonomous_worker' | 'mcp_agent' | 'api_client',
): ActivityLogEntry[] {
  return getActivityLog(db, { workspaceId, limit, actorType });
}
