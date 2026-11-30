/**
 * Deterministic anomaly detector (plan section 4, rule R13).
 *
 * Pure statistics, zero LLM cost: each day is tested against a rolling
 * baseline of the prior days using the modified Z-score
 * (Iglewicz–Hoaglin), 0.6745 * (x − median) / MAD, with |z| > 2.5
 * flagging a spike or drop. This module never writes to the database;
 * persisting findings as alerts is the dispatcher's job.
 *
 * Dispersion fallback chain (documented, deterministic): MAD is 0 on a
 * perfectly flat baseline, which would make every Z-score undefined.
 * When MAD is 0 the mean absolute deviation is used instead; when that
 * is also 0 (a truly flat baseline) a floor of max(1, 1% of |median|)
 * is used, so a real jump off a flat baseline still flags while a flat
 * series itself never flags (deviation 0 → z = 0). The floor also sets
 * the sensitivity limit: on a flat baseline only moves larger than
 * ~3.7% of the median can flag.
 *
 * Series checked: daily spend, daily CPL, daily leads (workspace
 * level, from P3's getDailySpendAndLeads), plus channel-scoped daily
 * Google Ads conversions and GA4 key events. Conversions are never
 * mixed across platforms (R7): each conversion series is queried with
 * its own channel filter.
 *
 * Channel attribution for workspace-level series: the channel that
 * contributed the most spend that day (best available attribution in
 * v1 — leads are not channel-attributed). When a day has no spend
 * rows, the range's top spend channel is used; when the workspace has
 * no spend rows at all, the leads' own channel (crm_revenue) is used.
 * Spend anomalies are keyed to `spend_vs_budget_pacing`, the
 * spend-derived overview KPI; the explanation always states the
 * observed spend in plain words.
 */
import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import { getDailySpendAndLeads } from '../kpi/engine';
import {
  channelSchema,
  dateRangeSchema,
  type Channel,
  type DateRange,
  type KpiKey,
} from '../schemas/shared';
import {
  anomalyReportSchema,
  anomalySchema,
  type AlertSeverity,
  type Anomaly,
  type AnomalyReport,
} from '../schemas/alerts';

/** Z-score at or above this magnitude is a critical anomaly. */
export const CRITICAL_Z_SCORE = 4;

/** Minimum prior data points before a day can be tested. */
export const DEFAULT_MIN_BASELINE_DAYS = 7;

/** Flag threshold on the absolute modified Z-score. */
export const DEFAULT_Z_THRESHOLD = 2.5;

/** Rolling baseline window in days. */
export const DEFAULT_LOOKBACK_DAYS = 28;

export interface SeriesPoint {
  date: string;
  value: number;
}

export interface SeriesFinding {
  date: string;
  observedValue: number;
  baselineMedian: number;
  zScore: number;
}

/** Median of a non-empty number list. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] as number;
  }
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** Mean absolute deviation from the median. */
function meanAbsoluteDeviation(values: readonly number[], center: number): number {
  let total = 0;
  for (const value of values) {
    total += Math.abs(value - center);
  }
  return total / values.length;
}

/** Dispersion for the modified Z-score, with the documented fallback chain. */
function dispersion(values: readonly number[], center: number): number {
  const deviations = values.map((value) => Math.abs(value - center));
  const mad = median(deviations);
  if (mad > 0) {
    return mad;
  }
  const meanAd = meanAbsoluteDeviation(values, center);
  if (meanAd > 0) {
    return meanAd;
  }
  return Math.max(1, Math.abs(center) * 0.01);
}

/**
 * Pure rolling-baseline anomaly scan over one series. Points must be
 * sorted by date ascending; only points with at least `minBaselineDays`
 * prior points are tested, and the baseline is the prior
 * `lookbackDays` points at most. Returns one finding per flagged point.
 */
export function detectSeriesAnomalies(
  points: readonly SeriesPoint[],
  options: {
    lookbackDays?: number;
    threshold?: number;
    minBaselineDays?: number;
  } = {},
): SeriesFinding[] {
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const threshold = options.threshold ?? DEFAULT_Z_THRESHOLD;
  const minBaselineDays = options.minBaselineDays ?? DEFAULT_MIN_BASELINE_DAYS;
  const findings: SeriesFinding[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i] as SeriesPoint;
    const baseline = points.slice(Math.max(0, i - lookbackDays), i);
    if (baseline.length < minBaselineDays) {
      continue;
    }
    const baselineValues = baseline.map((entry) => entry.value);
    const center = median(baselineValues);
    const scale = dispersion(baselineValues, center);
    const zScore = (0.6745 * (point.value - center)) / scale;
    if (Number.isFinite(zScore) && Math.abs(zScore) > threshold) {
      findings.push({
        date: point.date,
        observedValue: point.value,
        baselineMedian: center,
        zScore,
      });
    }
  }
  return findings;
}

export interface DetectAnomaliesOptions {
  /** Rolling baseline window in days. Default 28. */
  lookbackDays?: number;
  /** Last date tested; defaults to the latest date with data. */
  endDate?: string;
  /** Flag threshold on |z|. Default 2.5. */
  threshold?: number;
  /** Minimum prior data points before a day is tested. Default 7. */
  minBaselineDays?: number;
}

interface DailyTotalRow {
  metric_date: string;
  total: number;
}

/** Daily sums of one metric in one channel, scoped to the workspace (R6). */
function dailyMetricSeries(
  db: AppDatabase,
  scope: { workspaceId: string; isDemo: 0 | 1 },
  metricName: string,
  channel: Channel,
  range: DateRange,
): SeriesPoint[] {
  const rows = db.$client
    .prepare(
      'SELECT dm.metric_date AS metric_date, SUM(dm.metric_value) AS total ' +
        'FROM daily_metrics dm ' +
        'WHERE dm.workspace_id = ? AND dm.is_demo = ? ' +
        'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
        'AND dm.metric_name = ? AND dm.channel = ? ' +
        'GROUP BY dm.metric_date ORDER BY dm.metric_date',
    )
    .all(
      scope.workspaceId,
      scope.isDemo,
      range.start_date,
      range.end_date,
      metricName,
      channel,
    ) as DailyTotalRow[];
  return rows.map((row) => ({
    date: row.metric_date,
    value: Math.round(row.total),
  }));
}

interface SpendChannelRow {
  metric_date: string;
  channel: string;
  total: number;
}

/**
 * Dominant spend channel per day and for the whole range. Used only
 * for attributing workspace-level findings to a channel.
 */
function dominantSpendChannels(
  db: AppDatabase,
  scope: { workspaceId: string; isDemo: 0 | 1 },
  range: DateRange,
): { byDate: Map<string, Channel>; overall: Channel | null } {
  const rows = db.$client
    .prepare(
      'SELECT dm.metric_date AS metric_date, dm.channel AS channel, ' +
        'SUM(dm.metric_value) AS total FROM daily_metrics dm ' +
        'WHERE dm.workspace_id = ? AND dm.is_demo = ? ' +
        'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
        "AND dm.metric_name = 'spend_cents' " +
        'GROUP BY dm.metric_date, dm.channel',
    )
    .all(
      scope.workspaceId,
      scope.isDemo,
      range.start_date,
      range.end_date,
    ) as SpendChannelRow[];
  const byDate = new Map<string, Channel>();
  const dateTotals = new Map<string, { channel: Channel; total: number }>();
  const overallTotals = new Map<Channel, number>();
  for (const row of rows) {
    const channel = channelSchema.parse(row.channel);
    const current = dateTotals.get(row.metric_date);
    if (current === undefined || row.total > current.total) {
      dateTotals.set(row.metric_date, { channel, total: row.total });
    }
    overallTotals.set(channel, (overallTotals.get(channel) ?? 0) + row.total);
  }
  for (const [date, entry] of dateTotals) {
    byDate.set(date, entry.channel);
  }
  let overall: Channel | null = null;
  let overallTotal = 0;
  for (const [channel, total] of overallTotals) {
    if (overall === null || total > overallTotal) {
      overall = channel;
      overallTotal = total;
    }
  }
  return { byDate, overall };
}

function severityFor(zScore: number): AlertSeverity {
  return Math.abs(zScore) >= CRITICAL_Z_SCORE ? 'critical' : 'warning';
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

interface AnomalySeriesDef {
  /** Human label used in the plain-language explanation. */
  label: string;
  kpiKey: KpiKey;
  /** 'spend' | 'cpl' | 'leads' from the P3 daily series, or a raw metric. */
  kind: 'spend' | 'cpl' | 'leads' | 'metric';
  metricName?: string;
  channel?: Channel;
}

const SERIES_DEFS: readonly AnomalySeriesDef[] = [
  { label: 'Ad spend', kpiKey: 'spend_vs_budget_pacing', kind: 'spend' },
  { label: 'Cost per lead', kpiKey: 'cpl', kind: 'cpl' },
  { label: 'Leads', kpiKey: 'leads', kind: 'leads' },
  {
    label: 'Google Ads conversions',
    kpiKey: 'google_ads_conversions',
    kind: 'metric',
    metricName: 'google_ads_conversions',
    channel: 'google_ads',
  },
  {
    label: 'GA4 key events',
    kpiKey: 'ga4_key_events',
    kind: 'metric',
    metricName: 'ga4_key_events',
    channel: 'ga4',
  },
];

function explainFinding(
  def: AnomalySeriesDef,
  finding: SeriesFinding,
): string {
  const direction =
    finding.observedValue > finding.baselineMedian ? 'rose to' : 'fell to';
  return (
    `${def.label} ${direction} ${formatNumber(finding.observedValue)} on ` +
    `${finding.date}, compared with the baseline median of ` +
    `${formatNumber(finding.baselineMedian)} ` +
    `(modified z-score ${finding.zScore.toFixed(1)}).`
  );
}

function toUtcMs(date: string): number {
  const parts = date.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`invalid date: ${date}`);
  }
  return Date.UTC(year, month - 1, day);
}

function addDays(date: string, days: number): string {
  return new Date(toUtcMs(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Detect anomalies for a workspace. The tested window ends at
 * `endDate` (default: the latest date with any metric row) and spans
 * `lookbackDays` days before it. Returns a Zod-validated report; an
 * empty anomalies list means nothing crossed the threshold — never a
 * guess. Read-only: no rows are written.
 */
export function detectAnomalies(
  db: AppDatabase,
  workspaceId: string,
  options: DetectAnomaliesOptions = {},
): AnomalyReport {
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const threshold = options.threshold ?? DEFAULT_Z_THRESHOLD;
  const minBaselineDays =
    options.minBaselineDays ?? DEFAULT_MIN_BASELINE_DAYS;
  const scope = requireWorkspaceScope(db, workspaceId);

  const latest = db.$client
    .prepare(
      'SELECT MAX(dm.metric_date) AS latest FROM daily_metrics dm ' +
        'WHERE dm.workspace_id = ? AND dm.is_demo = ?',
    )
    .get(scope.workspaceId, scope.isDemo) as { latest: string | null };
  const endDate = options.endDate ?? latest.latest;
  if (endDate === null) {
    return anomalyReportSchema.parse({
      workspace_id: workspaceId,
      data_mode: scope.dataMode,
      anomalies: [],
    });
  }
  const range = dateRangeSchema.parse({
    start_date: addDays(endDate, -lookbackDays),
    end_date: endDate,
  });

  const daily = getDailySpendAndLeads(db, workspaceId, range);
  const spendChannels = dominantSpendChannels(db, scope, range);

  const anomalies: Anomaly[] = [];
  for (const def of SERIES_DEFS) {
    let points: SeriesPoint[];
    if (def.kind === 'metric') {
      const channel = def.channel as Channel;
      const metricName = def.metricName as string;
      points = dailyMetricSeries(db, scope, metricName, channel, range);
    } else {
      points = [];
      for (const day of daily) {
        if (!day.hasData) {
          continue;
        }
        if (def.kind === 'spend') {
          points.push({ date: day.date, value: day.spendCents });
        } else if (def.kind === 'leads') {
          points.push({ date: day.date, value: day.leads });
        } else if (day.cplCents !== null) {
          points.push({ date: day.date, value: day.cplCents });
        }
      }
    }
    const findings = detectSeriesAnomalies(points, {
      lookbackDays,
      threshold,
      minBaselineDays,
    });
    for (const finding of findings) {
      const channel =
        def.channel ??
        spendChannels.byDate.get(finding.date) ??
        spendChannels.overall ??
        'crm_revenue';
      anomalies.push(
        anomalySchema.parse({
          id: randomUUID(),
          channel,
          kpi_key: def.kpiKey,
          severity: severityFor(finding.zScore),
          observed_value: finding.observedValue,
          baseline_median: finding.baselineMedian,
          z_score: finding.zScore,
          date: finding.date,
          plain_explanation: explainFinding(def, finding),
        }),
      );
    }
  }

  anomalies.sort(
    (a, b) => a.date.localeCompare(b.date) || a.kpi_key.localeCompare(b.kpi_key),
  );
  return anomalyReportSchema.parse({
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    anomalies,
  });
}
