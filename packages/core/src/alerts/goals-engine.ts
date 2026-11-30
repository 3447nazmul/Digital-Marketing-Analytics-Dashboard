/**
 * Goals evaluation engine (plan section 4, rules R13–R17, R27).
 *
 * Compares computed KPI values against the workspace's active goals
 * and raises an alert per breach. Evaluation is range-driven: the
 * caller supplies the date range to evaluate over, and the goal's
 * `period` (daily/weekly/monthly) records the intended cadence — the
 * scheduler (P9) passes the matching window. A goal whose KPI has no
 * usable value over the range is skipped (insufficient data, never a
 * guess, R19–R20). Duplicate suppression lives in the dispatcher:
 * re-evaluating the same range never creates a second open alert.
 *
 * Value resolution: a goal with a channel evaluates that channel's
 * report; a goal without a channel tries the Owner Overview first,
 * then every channel report (KPI entries before diagnostics, so a
 * diagnostic that reuses a KPI key never shadows the real KPI).
 * Severity: warning by default; critical when the breach is at least
 * 50% beyond the target (ratio >= 1.5).
 */
import { and, eq } from 'drizzle-orm';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import { alerts, goals } from '../db/schema';
import {
  type Alert,
  type AlertSeverity,
  type Goal,
} from '../schemas/alerts';
import {
  channelSchema,
  dateRangeSchema,
  kpiKeySchema,
  type Channel,
  type DateRange,
  type KpiKey,
} from '../schemas/shared';
import { getChannelReport } from '../kpi/channels';
import { getOverviewKpis } from '../kpi/engine';
import {
  createAlert,
  mapAlertRow,
  type NotifyOptions,
} from './dispatcher';

export class AlertNotFoundError extends Error {
  readonly alertId: string;

  constructor(alertId: string) {
    super(`alert not found: ${alertId}`);
    this.name = 'AlertNotFoundError';
    this.alertId = alertId;
  }
}

export class AlertAlreadyResolvedError extends Error {
  readonly alertId: string;

  constructor(alertId: string) {
    super(`alert already resolved: ${alertId}`);
    this.name = 'AlertAlreadyResolvedError';
    this.alertId = alertId;
  }
}

const ALL_CHANNELS: readonly Channel[] = [
  'ga4',
  'google_ads',
  'meta_ads',
  'social',
  'email',
  'seo',
  'crm_revenue',
];

interface ResolvedKpiValue {
  key: KpiKey;
  label: string;
  value: number | null;
}

/** Find a KPI value in channel reports: KPI entries first, then diagnostics. */
function findInReports(
  reports: readonly {
    kpis: readonly { key: KpiKey; label: string; value: number | null }[];
    diagnostics: readonly {
      key: KpiKey;
      label: string;
      value: number | null;
    }[];
  }[],
  key: KpiKey,
): ResolvedKpiValue | null {
  for (const report of reports) {
    const entry = report.kpis.find((kpi) => kpi.key === key);
    if (entry !== undefined) {
      return { key: entry.key, label: entry.label, value: entry.value };
    }
  }
  for (const report of reports) {
    const entry = report.diagnostics.find(
      (diag) => diag.key === key && diagnosticLabelMatchesKey(diag.label, key),
    );
    if (entry !== undefined) {
      return { key: entry.key, label: entry.label, value: entry.value };
    }
  }
  return null;
}

/**
 * Diagnostics reuse KPI-family keys for component values (P3 decision
 * 7): the email report carries 'Sends' and 'Opens' diagnostics under
 * the key `email_open_rate`, alongside the real open-rate diagnostic.
 * A goal on a key must resolve to the diagnostic that actually
 * measures that key, so the label must contain the key's metric words
 * (channel prefix stripped, e.g. `email_open_rate` → "open rate").
 * Labels naming a different metric ('Sends') never match.
 */
function diagnosticLabelMatchesKey(label: string, key: KpiKey): boolean {
  const channelPrefixes = [
    'google_ads_',
    'crm_revenue_',
    'linkedin_',
    'meta_ads_',
    'ga4_',
    'email_',
    'social_',
    'seo_',
  ];
  let phrase: string = key;
  for (const prefix of channelPrefixes) {
    if (phrase.startsWith(prefix)) {
      phrase = phrase.slice(prefix.length);
      break;
    }
  }
  const words = phrase.split('_').join(' ');
  return label.toLowerCase().includes(words);
}

/** Resolve one goal's KPI value over the range, or null when unresolvable. */
function resolveGoalValue(
  db: AppDatabase,
  workspaceId: string,
  goal: Goal,
  range: DateRange,
): ResolvedKpiValue | null {
  if (goal.channel !== null && goal.channel !== undefined) {
    const channel = channelSchema.parse(goal.channel);
    const report = getChannelReport(db, workspaceId, channel, range);
    return findInReports([report], goal.kpi_key);
  }
  const overview = getOverviewKpis(db, workspaceId, range);
  const overviewEntry = overview.kpis.find((kpi) => kpi.key === goal.kpi_key);
  if (overviewEntry !== undefined) {
    return {
      key: overviewEntry.key,
      label: overviewEntry.label,
      value: overviewEntry.value,
    };
  }
  const reports = ALL_CHANNELS.map((channel) =>
    getChannelReport(db, workspaceId, channel, range),
  );
  return findInReports(reports, goal.kpi_key);
}

function isBreach(
  operator: 'lte' | 'gte',
  observed: number,
  target: number,
): boolean {
  return operator === 'lte' ? observed > target : observed < target;
}

/**
 * Severity from breach magnitude: the ratio of the observed value to
 * the target (lte) or the target to the observed value (gte). A
 * zero denominator means any breach is unbounded → critical.
 */
function severityForBreach(
  operator: 'lte' | 'gte',
  observed: number,
  target: number,
): AlertSeverity {
  let ratio: number;
  if (operator === 'lte') {
    ratio = target > 0 ? observed / target : Number.POSITIVE_INFINITY;
  } else {
    ratio = observed > 0 ? target / observed : Number.POSITIVE_INFINITY;
  }
  return ratio >= 1.5 ? 'critical' : 'warning';
}

function describeGoal(
  label: string,
  operator: 'lte' | 'gte',
  target: number,
): string {
  return operator === 'lte'
    ? `${label} above ${target}`
    : `${label} below ${target}`;
}

export interface EvaluateGoalsResult {
  /** Active goals considered. */
  evaluated: number;
  /** Alerts newly created by this run. */
  created: Alert[];
  /** Existing open/acknowledged alerts that suppressed a duplicate. */
  duplicatesSkipped: Alert[];
  /** Goals skipped because their KPI had no usable value. */
  skipped: { goalId: string; reason: string }[];
}

/**
 * Evaluate every active goal of a workspace over the given range.
 * Writes breach alerts through the dispatcher (with its duplicate
 * suppression, logging, and notification) and returns what happened.
 */
export async function evaluateGoals(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
  options: NotifyOptions = {},
): Promise<EvaluateGoalsResult> {
  const range = dateRangeSchema.parse(dateRange);
  const rows = db
    .select()
    .from(goals)
    .where(
      and(eq(goals.workspaceId, workspaceId), eq(goals.active, 1)),
    )
    .all();

  const created: Alert[] = [];
  const duplicatesSkipped: Alert[] = [];
  const skipped: { goalId: string; reason: string }[] = [];
  let evaluated = 0;

  for (const row of rows) {
    const parsedKey = kpiKeySchema.safeParse(row.kpiKey);
    const parsedPeriod =
      row.period === null
        ? null
        : (['daily', 'weekly', 'monthly'] as const).includes(
            row.period as 'daily' | 'weekly' | 'monthly',
          )
          ? (row.period as 'daily' | 'weekly' | 'monthly')
          : null;
    if (
      !parsedKey.success ||
      parsedPeriod === null ||
      (row.operator !== 'lte' && row.operator !== 'gte') ||
      typeof row.targetValue !== 'number' ||
      !Number.isFinite(row.targetValue)
    ) {
      skipped.push({
        goalId: row.id,
        reason: 'goal has an invalid key, period, operator, or target value',
      });
      continue;
    }
    evaluated += 1;
    const goal: Goal = {
      id: row.id,
      workspace_id: row.workspaceId,
      ...(row.channel === null
        ? {}
        : { channel: channelSchema.parse(row.channel) }),
      kpi_key: parsedKey.data,
      operator: row.operator,
      target_value: row.targetValue,
      period: parsedPeriod,
      active: row.active === 1,
    };
    const resolved = resolveGoalValue(db, workspaceId, goal, range);
    if (resolved === null || resolved.value === null) {
      skipped.push({
        goalId: row.id,
        reason: 'no usable KPI value over the evaluated range',
      });
      continue;
    }
    const observed = resolved.value;
    const target = row.targetValue;
    if (!isBreach(row.operator, observed, target)) {
      continue;
    }
    const severity = severityForBreach(row.operator, observed, target);
    const title = `Goal breached: ${describeGoal(resolved.label, row.operator, target)}`;
    const explanation =
      `${resolved.label} was ${observed} over ` +
      `${range.start_date} to ${range.end_date}, ` +
      `${row.operator === 'lte' ? 'above' : 'below'} the goal of ` +
      `${row.operator === 'lte' ? 'at most' : 'at least'} ${target}.`;
    const result = await createAlert(
      db,
      {
        workspaceId,
        type: 'goal_breach',
        severity,
        channel:
          goal.channel === null || goal.channel === undefined
            ? null
            : channelSchema.parse(goal.channel),
        kpiKey: goal.kpi_key,
        title,
        explanation,
        observedValue: observed,
        expectedValue: target,
        dateRange: range,
      },
      options,
    );
    if (result.created) {
      created.push(result.alert);
    } else {
      duplicatesSkipped.push(result.alert);
    }
  }

  return { evaluated, created, duplicatesSkipped, skipped };
}

function readAlert(db: AppDatabase, alertId: string): Alert {
  const row = db
    .select()
    .from(alerts)
    .where(eq(alerts.id, alertId))
    .get();
  if (row === undefined) {
    throw new AlertNotFoundError(alertId);
  }
  return mapAlertRow(row);
}

function transitionAlert(
  db: AppDatabase,
  alertId: string,
  userId: string,
  status: 'acknowledged' | 'resolved',
  action: string,
): Alert {
  const current = readAlert(db, alertId);
  if (current.status === status) {
    return current;
  }
  if (current.status === 'resolved') {
    throw new AlertAlreadyResolvedError(alertId);
  }
  db.update(alerts)
    .set({ status })
    .where(eq(alerts.id, alertId))
    .run();
  const updated = readAlert(db, alertId);
  logActivity(db, {
    workspaceId: updated.workspace_id,
    actorType: 'user',
    actorId: userId,
    action,
    status: 'success',
    summary: `Alert ${alertId} ${status}`,
    metadata: { alertId },
  });
  return updated;
}

/**
 * Acknowledge an open alert. Idempotent for already-acknowledged
 * alerts; throws AlertAlreadyResolvedError for resolved ones.
 */
export function acknowledgeAlert(
  db: AppDatabase,
  alertId: string,
  userId: string,
): Alert {
  return transitionAlert(db, alertId, userId, 'acknowledged', 'alert.acknowledged');
}

/** Resolve an open or acknowledged alert. Idempotent. */
export function resolveAlert(
  db: AppDatabase,
  alertId: string,
  userId: string,
): Alert {
  const current = readAlert(db, alertId);
  if (current.status === 'resolved') {
    return current;
  }
  return transitionAlert(db, alertId, userId, 'resolved', 'alert.resolved');
}
