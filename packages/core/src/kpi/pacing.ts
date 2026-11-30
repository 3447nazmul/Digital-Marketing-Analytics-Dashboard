/**
 * Spend-vs-budget pacing calculator (plan sections 4 and 8-P3).
 *
 * Definitions (deterministic, no wall-clock dependence so tests can pin
 * exact values):
 * - The queried period is explicit (start/end dates). For a calendar
 *   month the period is the whole month.
 * - spent_cents is the sum of `spend_cents` rows (all ad channels) in
 *   the period, scoped to the workspace and its demo/real mode (R6).
 * - budget_cents is the workspace's monthly budget. A workspace with no
 *   monthly budget has no pacing to compute: computeSpendPacing returns
 *   null and getSpendPacing throws PacingBudgetMissingError. A budget
 *   of exactly 0 reports pacing_ratio null (division by zero, R11)
 *   rather than 0 or Infinity.
 * - pacing_ratio is spent / budget for the period: the fraction of the
 *   budget consumed. It is NOT time-prorated: prorating needs "today",
 *   which would make results non-reproducible. Time-aware pacing is a
 *   documented future enhancement, not a silent guess.
 * - Money stays integer minor units (R11); the spent sum is rounded to
 *   the nearest integer because metric_value is stored as REAL.
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import { workspaces } from '../db/schema';
import { spendPacingSchema, type SpendPacing } from '../schemas/kpi';
import { dateRangeSchema } from '../schemas/shared';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The workspace has no monthly budget, so pacing cannot be computed. */
export class PacingBudgetMissingError extends Error {
  readonly workspaceId: string;

  constructor(workspaceId: string) {
    super(`workspace ${workspaceId} has no monthly budget configured`);
    this.name = 'PacingBudgetMissingError';
    this.workspaceId = workspaceId;
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Sum `spend_cents` rows for a workspace scope in a date range.
 * Returns 0 when no spend rows exist (nothing spent is a real zero,
 * not missing data, for the pacing report).
 */
function sumSpendCents(
  db: AppDatabase,
  workspaceId: string,
  isDemo: 0 | 1,
  startDate: string,
  endDate: string,
): number {
  const row = db.$client
    .prepare(
      'SELECT COALESCE(SUM(metric_value), 0) AS total FROM daily_metrics ' +
        'WHERE workspace_id = ? AND is_demo = ? AND metric_name = ? ' +
        'AND metric_date >= ? AND metric_date <= ?',
    )
    .get(workspaceId, isDemo, 'spend_cents', startDate, endDate) as {
    total: number;
  };
  return Math.round(row.total);
}

/**
 * Compute pacing for an explicit date range. Returns null when the
 * workspace has no monthly budget configured.
 */
export function computeSpendPacing(
  db: AppDatabase,
  workspaceId: string,
  startDate: string,
  endDate: string,
): SpendPacing | null {
  const range = dateRangeSchema.parse({
    start_date: startDate,
    end_date: endDate,
  });
  const scope = requireWorkspaceScope(db, workspaceId);
  const workspace = db
    .select({
      currency: workspaces.currency,
      monthlyBudgetCents: workspaces.monthlyBudgetCents,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (workspace === undefined) {
    // requireWorkspaceScope already threw WorkspaceNotFoundError when the
    // workspace is missing; this is unreachable, kept for type safety.
    throw new Error(`workspace not found: ${workspaceId}`);
  }
  const budgetCents = workspace.monthlyBudgetCents;
  if (budgetCents === null || budgetCents === undefined) {
    return null;
  }
  const spentCents = sumSpendCents(
    db,
    workspaceId,
    scope.isDemo,
    range.start_date,
    range.end_date,
  );
  return spendPacingSchema.parse({
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    period_start: range.start_date,
    period_end: range.end_date,
    budget_cents: budgetCents,
    spent_cents: spentCents,
    remaining_cents: budgetCents - spentCents,
    pacing_ratio: budgetCents === 0 ? null : spentCents / budgetCents,
  });
}

/**
 * Compute pacing for a whole calendar month ("YYYY-MM"). Throws
 * PacingBudgetMissingError when the workspace has no monthly budget.
 */
export function getSpendPacing(
  db: AppDatabase,
  workspaceId: string,
  month: string,
): SpendPacing {
  if (!MONTH_RE.test(month)) {
    throw new Error(`month must be YYYY-MM with a real month, got: ${month}`);
  }
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const startDate = `${month}-01`;
  const endDate = `${month}-${String(daysInMonth(year, monthNumber)).padStart(2, '0')}`;
  const pacing = computeSpendPacing(db, workspaceId, startDate, endDate);
  if (pacing === null) {
    throw new PacingBudgetMissingError(workspaceId);
  }
  return pacing;
}
