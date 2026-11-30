/**
 * Append-only activity log (rule R17).
 *
 * Every autonomous job run, alert dispatch, AI call, and approval decision
 * is recorded here. This module deliberately exports NO update or delete
 * operation: the log is append-only by construction. Reads are filtered by
 * workspace so one client's log never leaks into another workspace.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import { activityLog } from '../db/schema';

export const ACTOR_TYPES = [
  'user',
  'autonomous_worker',
  'mcp_agent',
  'api_client',
] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const ACTIVITY_STATUSES = [
  'success',
  'failed',
  'skipped_quota',
  'blocked_policy',
] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

export interface LogActivityInput {
  workspaceId: string;
  actorType: ActorType;
  actorId: string;
  action: string;
  status: ActivityStatus;
  summary: string;
  /** Structured detail, stored as JSON text in metadata_json. */
  metadata?: unknown;
}

export interface ActivityLogEntry {
  id: string;
  workspaceId: string;
  actorType: ActorType;
  actorId: string;
  action: string;
  status: ActivityStatus;
  summary: string;
  metadataJson: string | null;
  createdAt: string;
}

/**
 * Append one entry to the activity log. Returns the new entry's id.
 * Metadata must be JSON-serialisable; non-serialisable values throw, so a
 * bad caller can never silently write a corrupt row.
 */
export function logActivity(db: AppDatabase, input: LogActivityInput): string {
  const id = randomUUID();
  const metadataJson =
    input.metadata === undefined ? null : JSON.stringify(input.metadata);
  db.insert(activityLog)
    .values({
      id,
      workspaceId: input.workspaceId,
      actorType: input.actorType,
      actorId: input.actorId,
      action: input.action,
      status: input.status,
      summary: input.summary,
      metadataJson,
    })
    .run();
  return id;
}

export interface GetActivityLogOptions {
  workspaceId: string;
  limit?: number;
  actorType?: ActorType;
}

/**
 * Read a workspace's log, newest first. The limit is clamped to 1–100 so
 * one call can never dump the whole table.
 */
export function getActivityLog(
  db: AppDatabase,
  options: GetActivityLogOptions,
): ActivityLogEntry[] {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const conditions = [eq(activityLog.workspaceId, options.workspaceId)];
  if (options.actorType !== undefined) {
    conditions.push(eq(activityLog.actorType, options.actorType));
  }
  const rows = db
    .select()
    .from(activityLog)
    .where(and(...conditions))
    .orderBy(desc(activityLog.createdAt), desc(sql`rowid`))
    .limit(limit)
    .all();
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    actorType: row.actorType as ActorType,
    actorId: row.actorId ?? '',
    action: row.action ?? '',
    status: row.status as ActivityStatus,
    summary: row.summary ?? '',
    metadataJson: row.metadataJson,
    createdAt: row.createdAt,
  }));
}
