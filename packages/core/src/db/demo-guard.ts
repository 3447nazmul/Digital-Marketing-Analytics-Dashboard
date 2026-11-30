/**
 * Query-layer guard for demo/real isolation (rule R6).
 *
 * Every KPI, chart, AI, report, REST, and MCP query must resolve its
 * workspace through this guard and filter by BOTH workspace_id and is_demo.
 * The database triggers (migrate.ts) are the last line of defence at write
 * time; this guard is the read-time defence that stops a query from ever
 * aggregating across the demo/real boundary.
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from './client';
import { workspaces } from './schema';
import type { DataMode } from '../schemas/shared';

export type { DataMode };

export function modeFromFlag(isDemo: number): DataMode {
  return isDemo === 1 ? 'demo' : 'real';
}

export class WorkspaceNotFoundError extends Error {
  readonly workspaceId: string;

  constructor(workspaceId: string) {
    super(`workspace not found: ${workspaceId}`);
    this.name = 'WorkspaceNotFoundError';
    this.workspaceId = workspaceId;
  }
}

export class DemoRealMismatchError extends Error {
  readonly workspaceId: string;
  readonly expected: DataMode;
  readonly actual: DataMode;

  constructor(workspaceId: string, expected: DataMode, actual: DataMode) {
    super(
      `demo/real isolation violation: workspace ${workspaceId} is ${actual}, expected ${expected}`,
    );
    this.name = 'DemoRealMismatchError';
    this.workspaceId = workspaceId;
    this.expected = expected;
    this.actual = actual;
  }
}

/** Read a workspace's data mode. Throws WorkspaceNotFoundError when missing. */
export function getWorkspaceMode(
  db: AppDatabase,
  workspaceId: string,
): DataMode {
  const row = db
    .select({ isDemo: workspaces.isDemo })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (row === undefined) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  return modeFromFlag(row.isDemo);
}

/**
 * Assert a workspace is in the expected mode and return that mode.
 * Throws DemoRealMismatchError on mismatch — callers must never catch and
 * continue with the wrong mode.
 */
export function assertWorkspaceMode(
  db: AppDatabase,
  workspaceId: string,
  expected: DataMode,
): DataMode {
  const actual = getWorkspaceMode(db, workspaceId);
  if (actual !== expected) {
    throw new DemoRealMismatchError(workspaceId, expected, actual);
  }
  return actual;
}

export interface WorkspaceScope {
  workspaceId: string;
  /** 0 for real workspaces, 1 for demo workspaces — use in WHERE clauses. */
  isDemo: 0 | 1;
  dataMode: DataMode;
}

/**
 * Resolve the scope every query for a workspace must filter by. Queries
 * must constrain BOTH workspace_id and is_demo to these values and must
 * tag every response payload with dataMode (R6, plan section 3).
 */
export function requireWorkspaceScope(
  db: AppDatabase,
  workspaceId: string,
): WorkspaceScope {
  const dataMode = getWorkspaceMode(db, workspaceId);
  return {
    workspaceId,
    isDemo: dataMode === 'demo' ? 1 : 0,
    dataMode,
  };
}
