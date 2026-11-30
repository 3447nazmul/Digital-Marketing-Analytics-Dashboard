/**
 * Shared helpers for worker jobs (P9).
 *
 * All reads use raw SQL through db.$client: importing drizzle-orm
 * operators from @dmad/worker would hit the pnpm strict-isolation trap
 * P1/P4 documented. Dates are plain YYYY-MM-DD strings; "local" means
 * the wall-clock date in the workspace's timezone (Intl, no new dep).
 * UTC date math mirrors the P4 anomaly detector's helpers.
 */
import type { AppDatabase } from '@dmad/core';
import { localParts } from '../scheduler';

export interface WorkspaceRow {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  isDemo: 0 | 1;
  currency: string;
  timezone: string;
  monthlyBudgetCents: number | null;
  brandLogoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
  aiDataConsent: 0 | 1;
  createdAt: string;
}

/** Fetch one workspace row, or null when it does not exist. */
export function readWorkspace(db: AppDatabase, workspaceId: string): WorkspaceRow | null {
  const row = db.$client
    .prepare('SELECT * FROM workspaces WHERE id = ?')
    .get(workspaceId) as Record<string, unknown> | undefined;
  if (row === undefined) {
    return null;
  }
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    name: String(row.name),
    slug: String(row.slug),
    isDemo: row.is_demo === 1 ? 1 : 0,
    currency: String(row.currency),
    timezone: String(row.timezone),
    monthlyBudgetCents:
      row.monthly_budget_cents === null ? null : Number(row.monthly_budget_cents),
    brandLogoUrl: row.brand_logo_url === null ? null : String(row.brand_logo_url),
    brandPrimaryHex:
      row.brand_primary_hex === null ? null : String(row.brand_primary_hex),
    brandAccentHex:
      row.brand_accent_hex === null ? null : String(row.brand_accent_hex),
    aiDataConsent: row.ai_data_consent === 1 ? 1 : 0,
    createdAt: String(row.created_at),
  };
}

/** The workspace owner's email address, if one is stored. */
export function ownerEmail(db: AppDatabase, workspaceId: string): string | null {
  const row = db.$client
    .prepare(
      'SELECT u.email AS email FROM workspaces w ' +
        'INNER JOIN users u ON u.id = w.owner_id WHERE w.id = ?',
    )
    .get(workspaceId) as { email: unknown } | undefined;
  const email = row?.email;
  return typeof email === 'string' && email !== '' ? email : null;
}

/** Latest metric date for the workspace (R6-scoped), or null when empty. */
export function latestMetricDate(db: AppDatabase, workspace: WorkspaceRow): string | null {
  const row = db.$client
    .prepare(
      'SELECT MAX(metric_date) AS latest FROM daily_metrics ' +
        'WHERE workspace_id = ? AND is_demo = ?',
    )
    .get(workspace.id, workspace.isDemo) as { latest: unknown } | undefined;
  return typeof row?.latest === 'string' ? row.latest : null;
}

/** True when the workspace has any metric rows at all. */
export function hasMetricRows(db: AppDatabase, workspace: WorkspaceRow): boolean {
  const row = db.$client
    .prepare(
      'SELECT COUNT(*) AS n FROM daily_metrics WHERE workspace_id = ? AND is_demo = ?',
    )
    .get(workspace.id, workspace.isDemo) as { n: number };
  return row.n > 0;
}

/** Wall-clock YYYY-MM-DD of `instant` in `timeZone`. */
export function localDateString(instant: Date, timeZone: string): string {
  const parts = localParts(instant, timeZone);
  const month = String(parts.month).padStart(2, '0');
  const day = String(parts.day).padStart(2, '0');
  return `${parts.year}-${month}-${day}`;
}

function parseDateParts(date: string): { year: number; month: number; day: number } {
  const segments = date.split('-');
  const year = Number(segments[0]);
  const month = Number(segments[1]);
  const day = Number(segments[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error(`invalid date: ${date}`);
  }
  return { year, month, day };
}

/** Add (or subtract) whole days from a YYYY-MM-DD string, in UTC. */
export function addDays(date: string, days: number): string {
  const { year, month, day } = parseDateParts(date);
  return new Date(Date.UTC(year, month - 1, day) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Weekday of a YYYY-MM-DD string: 0 = Sunday .. 6 = Saturday. */
export function weekdayOf(date: string): number {
  const { year, month, day } = parseDateParts(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Monday..Sunday bounds of the ISO week containing `date`. */
export function isoWeekBounds(date: string): { monday: string; sunday: string } {
  const offset = (weekdayOf(date) + 6) % 7; // days since Monday
  const monday = addDays(date, -offset);
  return { monday, sunday: addDays(monday, 6) };
}

/** The previous completed ISO week (Monday..Sunday) before `date`. */
export function previousIsoWeek(date: string): { monday: string; sunday: string } {
  const { monday } = isoWeekBounds(date);
  const prevMonday = addDays(monday, -7);
  return { monday: prevMonday, sunday: addDays(prevMonday, 6) };
}

/** First day of the calendar month containing `date`. */
export function firstOfMonth(date: string): string {
  const { year, month } = parseDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/**
 * The report row the autonomous worker already created for this
 * workspace + period, if any (weekly-report idempotency: a retried run
 * reuses the report instead of inserting a duplicate).
 */
export function existingAutonomousReport(
  db: AppDatabase,
  workspaceId: string,
  periodStart: string,
  periodEnd: string,
): string | null {
  const row = db.$client
    .prepare(
      'SELECT id FROM reports WHERE workspace_id = ? AND period_start = ? ' +
        "AND period_end = ? AND created_by = 'autonomous_worker' ORDER BY created_at ASC LIMIT 1",
    )
    .get(workspaceId, periodStart, periodEnd) as { id: unknown } | undefined;
  return typeof row?.id === 'string' ? row.id : null;
}

/**
 * True when a successful 'report.emailed' activity entry already
 * exists for this report id (resend guard: a retried weekly-report run
 * never emails the same report twice).
 */
export function wasReportEmailed(db: AppDatabase, workspaceId: string, reportId: string): boolean {
  const rows = db.$client
    .prepare(
      'SELECT metadata_json FROM activity_log ' +
        "WHERE workspace_id = ? AND action = 'report.emailed' AND status = 'success'",
    )
    .all(workspaceId) as { metadata_json: unknown }[];
  for (const row of rows) {
    if (typeof row.metadata_json !== 'string') {
      continue;
    }
    try {
      const metadata = JSON.parse(row.metadata_json) as { report_id?: unknown };
      if (metadata.report_id === reportId) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

/** Active goal periods present in the workspace (for goal-check cadence). */
export function activeGoalPeriods(db: AppDatabase, workspaceId: string): Set<string> {
  const rows = db.$client
    .prepare(
      'SELECT DISTINCT period FROM goals WHERE workspace_id = ? AND active = 1',
    )
    .all(workspaceId) as { period: unknown }[];
  const periods = new Set<string>();
  for (const row of rows) {
    if (typeof row.period === 'string') {
      periods.add(row.period);
    }
  }
  return periods;
}
