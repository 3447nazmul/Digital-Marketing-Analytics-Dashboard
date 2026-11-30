/**
 * Owner Overview KPI engine (plan sections 4 and 8-P3).
 *
 * Honesty rules applied throughout (R7, R10, R11):
 * - Platform metrics with different definitions are never summed: GA4
 *   `ga4_key_events` and Google Ads `google_ads_conversions` are distinct
 *   metric names and are never combined. Spend (`spend_cents`) is the one
 *   shared metric name across ad channels because it has one definition
 *   (ad spend, integer minor units) everywhere it is written.
 * - A KPI with no usable input rows returns null (insufficient data),
 *   never 0, never a guess. A present-but-zero denominator also returns
 *   null (division by zero, R11). A present zero numerator is a real
 *   zero (e.g. 0 leads recorded is not the same as no lead data).
 * - Every value carries its provenance: the source labels and import
 *   batch ids of the rows it was computed from, plus the exact date
 *   range (R10). Provenance covers the current period only; deltas are
 *   computed from the previous equal-length period.
 * - Deltas are period-over-period: the previous window is the same
 *   number of days immediately before the requested start date. A delta
 *   is null when either side is null or the previous value is 0.
 * - Money is integer minor units with the workspace currency (R11).
 *   Ratio KPIs (rates, ROAS, pacing) use unit `ratio` and carry no
 *   currency field.
 *
 * The engine takes the database handle explicitly (like the ingestion
 * functions) so tests can point it at isolated databases. Inputs use
 * the frozen snake_case wire types; mapping to camelCase happens at
 * the API/MCP boundary (P7/P10), not here.
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import {
  requireWorkspaceScope,
  WorkspaceNotFoundError,
  type WorkspaceScope,
} from '../db/demo-guard';
import { workspaces } from '../db/schema';
import {
  currencySchema,
  dateRangeSchema,
  type DateRange,
  type KpiKey,
  type MetricUnit,
} from '../schemas/shared';
import {
  kpiOverviewResponseSchema,
  kpiValueSchema,
  revenueBySourceSchema,
  type KpiOverviewResponse,
  type KpiValue,
  type RevenueBySource,
} from '../schemas/kpi';
import { computeSpendPacing } from './pacing';

/** One metric's aggregate over a date range, with provenance. */
export interface MetricAggregate {
  /** Sum of metric_value. 0 when no rows exist (see rowCount). */
  sum: number;
  /** Number of daily_metrics rows behind the sum. */
  rowCount: number;
  /** Distinct import batch ids that contributed rows. */
  batchIds: string[];
  /** Distinct data-source labels that contributed rows. */
  sourceLabels: string[];
}

interface AggregateRow {
  metric_name: string;
  total: number;
  row_count: number;
  batch_ids: string | null;
  source_labels: string | null;
}

/** Unit separator: GROUP_CONCAT delimiter that cannot appear in labels. */
const CONCAT_SEPARATOR = '\u001f';

/** Split a GROUP_CONCAT result back into distinct values. */
function splitConcatenated(value: string | null): string[] {
  if (value === null || value === '') {
    return [];
  }
  return [...new Set(value.split(CONCAT_SEPARATOR).filter((part) => part !== ''))];
}

/**
 * Aggregate metric sums + provenance for one workspace scope and date
 * range. Queries are always scoped by workspace_id AND is_demo (R6).
 * When `channels` is given, only rows from those channels are counted.
 */
export function aggregateMetrics(
  db: AppDatabase,
  scope: WorkspaceScope,
  options: {
    metricNames: readonly string[];
    channels?: readonly string[];
    startDate: string;
    endDate: string;
  },
): Map<string, MetricAggregate> {
  const result = new Map<string, MetricAggregate>();
  if (options.metricNames.length === 0) {
    return result;
  }
  const metricPlaceholders = options.metricNames.map(() => '?').join(', ');
  let sql =
    'SELECT dm.metric_name AS metric_name, SUM(dm.metric_value) AS total, ' +
    `COUNT(*) AS row_count, GROUP_CONCAT(dm.batch_id, char(31)) AS batch_ids, ` +
    'GROUP_CONCAT(COALESCE(ds.label, ds.id), char(31)) AS source_labels ' +
    'FROM daily_metrics dm JOIN data_sources ds ON ds.id = dm.source_id ' +
    'WHERE dm.workspace_id = ? AND dm.is_demo = ? ' +
    'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
    `AND dm.metric_name IN (${metricPlaceholders})`;
  const params: unknown[] = [
    scope.workspaceId,
    scope.isDemo,
    options.startDate,
    options.endDate,
    ...options.metricNames,
  ];
  if (options.channels !== undefined && options.channels.length > 0) {
    const channelPlaceholders = options.channels.map(() => '?').join(', ');
    sql += ` AND dm.channel IN (${channelPlaceholders})`;
    params.push(...options.channels);
  }
  sql += ' GROUP BY dm.metric_name';
  const rows = db.$client.prepare(sql).all(...params) as AggregateRow[];
  for (const row of rows) {
    result.set(row.metric_name, {
      sum: row.total,
      rowCount: row.row_count,
      batchIds: splitConcatenated(row.batch_ids),
      sourceLabels: splitConcatenated(row.source_labels),
    });
  }
  return result;
}

/** Union provenance (batch ids + source labels) over metric names. */
function unionProvenance(
  aggregates: Map<string, MetricAggregate>,
  metricNames: readonly string[],
): { batchIds: string[]; sourceLabels: string[] } {
  const batchIds = new Set<string>();
  const sourceLabels = new Set<string>();
  for (const name of metricNames) {
    const agg = aggregates.get(name);
    if (agg !== undefined) {
      for (const id of agg.batchIds) {
        batchIds.add(id);
      }
      for (const label of agg.sourceLabels) {
        sourceLabels.add(label);
      }
    }
  }
  return { batchIds: [...batchIds], sourceLabels: [...sourceLabels] };
}

/** A summed total, or null when no rows exist for the metric. */
function totalOrNull(
  aggregates: Map<string, MetricAggregate>,
  metricName: string,
): number | null {
  const agg = aggregates.get(metricName);
  if (agg === undefined || agg.rowCount === 0) {
    return null;
  }
  return agg.sum;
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

function fromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return fromUtcMs(toUtcMs(date) + days * 86_400_000);
}

function dayCount(startDate: string, endDate: string): number {
  return Math.round((toUtcMs(endDate) - toUtcMs(startDate)) / 86_400_000) + 1;
}

/** The equal-length window immediately before the requested range. */
export function previousDateRange(range: DateRange): DateRange {
  const length = dayCount(range.start_date, range.end_date);
  const endDate = addDays(range.start_date, -1);
  const startDate = addDays(endDate, -(length - 1));
  return { start_date: startDate, end_date: endDate };
}

/** Percentage change from previous to current; null when uncomputable. */
export function deltaPct(
  current: number | null,
  previous: number | null,
): number | null {
  if (current === null || previous === null || previous === 0) {
    return null;
  }
  return ((current - previous) / previous) * 100;
}

/** Read and validate the workspace currency (wire format, R11). */
function readWorkspaceCurrency(db: AppDatabase, workspaceId: string): string {
  const row = db
    .select({ currency: workspaces.currency })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (row === undefined) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  return currencySchema.parse(row.currency);
}

interface OverviewInputs {
  spend: number | null;
  leads: number | null;
  customers: number | null;
  revenue: number | null;
  sessions: number | null;
  keyEvents: number | null;
  pacingRatio: number | null;
}

interface OverviewValues {
  leads: number | null;
  cpl: number | null;
  leadToCustomerRate: number | null;
  cac: number | null;
  pacing: number | null;
  revenue: number | null;
  roas: number | null;
  conversionRate: number | null;
}

/**
 * Pure derivation of the 8 overview values from summed inputs. Both the
 * current and previous periods go through this function so deltas
 * compare like with like. A derived value is null unless every input
 * it needs has rows and every denominator is greater than zero.
 */
function computeOverviewValues(inputs: OverviewInputs): OverviewValues {
  return {
    leads: inputs.leads,
    cpl:
      inputs.spend !== null && inputs.leads !== null && inputs.leads > 0
        ? inputs.spend / inputs.leads
        : null,
    leadToCustomerRate:
      inputs.leads !== null &&
      inputs.customers !== null &&
      inputs.leads > 0
        ? inputs.customers / inputs.leads
        : null,
    cac:
      inputs.spend !== null &&
      inputs.customers !== null &&
      inputs.customers > 0
        ? inputs.spend / inputs.customers
        : null,
    pacing: inputs.pacingRatio,
    revenue: inputs.revenue,
    roas:
      inputs.spend !== null && inputs.revenue !== null && inputs.spend > 0
        ? inputs.revenue / inputs.spend
        : null,
    conversionRate:
      inputs.sessions !== null &&
      inputs.keyEvents !== null &&
      inputs.sessions > 0
        ? inputs.keyEvents / inputs.sessions
        : null,
  };
}

function overviewInputs(
  aggregates: Map<string, MetricAggregate>,
  ga4Aggregates: Map<string, MetricAggregate>,
  pacingRatio: number | null,
): OverviewInputs {
  return {
    spend: totalOrNull(aggregates, 'spend_cents'),
    leads: totalOrNull(aggregates, 'leads'),
    customers: totalOrNull(aggregates, 'new_customers'),
    revenue: totalOrNull(aggregates, 'revenue_cents'),
    sessions: totalOrNull(ga4Aggregates, 'sessions'),
    keyEvents: totalOrNull(ga4Aggregates, 'ga4_key_events'),
    pacingRatio,
  };
}

function buildKpiEntry(
  key: KpiKey,
  label: string,
  value: number | null,
  unit: MetricUnit,
  delta: number | null,
  provenance: { batchIds: string[]; sourceLabels: string[] },
  currency?: string,
): KpiValue {
  return kpiValueSchema.parse({
    key,
    label,
    value,
    unit,
    ...(currency !== undefined ? { currency } : {}),
    delta_pct: delta,
    metric_class: 'kpi_input',
    source_labels: provenance.sourceLabels,
    batch_ids: provenance.batchIds,
  });
}

/**
 * The 8 starter Owner Overview KPIs for a workspace and date range
 * (R1: always exactly 8 entries; uncomputable values are null, never
 * omitted, so the UI can show "no data yet" instead of guessing).
 */
export function getOverviewKpis(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
): KpiOverviewResponse {
  const range = dateRangeSchema.parse(dateRange);
  const scope = requireWorkspaceScope(db, workspaceId);
  const currency = readWorkspaceCurrency(db, workspaceId);

  const queryRange = (
    startDate: string,
    endDate: string,
  ): {
    aggregates: Map<string, MetricAggregate>;
    ga4Aggregates: Map<string, MetricAggregate>;
    pacingRatio: number | null;
  } => {
    const aggregates = aggregateMetrics(db, scope, {
      metricNames: ['spend_cents', 'leads', 'new_customers', 'revenue_cents'],
      startDate,
      endDate,
    });
    const ga4Aggregates = aggregateMetrics(db, scope, {
      metricNames: ['sessions', 'ga4_key_events'],
      channels: ['ga4'],
      startDate,
      endDate,
    });
    const pacing = computeSpendPacing(db, workspaceId, startDate, endDate);
    return {
      aggregates,
      ga4Aggregates,
      pacingRatio: pacing === null ? null : pacing.pacing_ratio,
    };
  };

  const current = queryRange(range.start_date, range.end_date);
  const previousRange = previousDateRange(range);
  const previous = queryRange(previousRange.start_date, previousRange.end_date);

  const currentValues = computeOverviewValues(
    overviewInputs(current.aggregates, current.ga4Aggregates, current.pacingRatio),
  );
  const previousValues = computeOverviewValues(
    overviewInputs(previous.aggregates, previous.ga4Aggregates, previous.pacingRatio),
  );

  const spendProvenance = unionProvenance(current.aggregates, ['spend_cents']);
  const leadsProvenance = unionProvenance(current.aggregates, ['leads']);
  const customersProvenance = unionProvenance(current.aggregates, ['new_customers']);
  const revenueProvenance = unionProvenance(current.aggregates, ['revenue_cents']);
  const ga4Provenance = unionProvenance(current.ga4Aggregates, [
    'sessions',
    'ga4_key_events',
  ]);

  const kpis: KpiValue[] = [
    buildKpiEntry(
      'leads',
      'Leads',
      currentValues.leads,
      'count',
      deltaPct(currentValues.leads, previousValues.leads),
      leadsProvenance,
    ),
    buildKpiEntry(
      'cpl',
      'Cost per lead',
      currentValues.cpl,
      'currency_cents',
      deltaPct(currentValues.cpl, previousValues.cpl),
      unionProvenance(current.aggregates, ['spend_cents', 'leads']),
      currency,
    ),
    buildKpiEntry(
      'lead_to_customer_rate',
      'Lead-to-customer rate',
      currentValues.leadToCustomerRate,
      'ratio',
      deltaPct(currentValues.leadToCustomerRate, previousValues.leadToCustomerRate),
      unionProvenance(current.aggregates, ['leads', 'new_customers']),
    ),
    buildKpiEntry(
      'cac',
      'Cost per customer (CAC)',
      currentValues.cac,
      'currency_cents',
      deltaPct(currentValues.cac, previousValues.cac),
      unionProvenance(current.aggregates, ['spend_cents', 'new_customers']),
      currency,
    ),
    buildKpiEntry(
      'spend_vs_budget_pacing',
      'Spend vs budget pacing',
      currentValues.pacing,
      'ratio',
      deltaPct(currentValues.pacing, previousValues.pacing),
      spendProvenance,
    ),
    buildKpiEntry(
      'revenue_by_source',
      'Revenue by source',
      currentValues.revenue,
      'currency_cents',
      deltaPct(currentValues.revenue, previousValues.revenue),
      revenueProvenance,
      currency,
    ),
    buildKpiEntry(
      'roas',
      'Return on ad spend (ROAS)',
      currentValues.roas,
      'ratio',
      deltaPct(currentValues.roas, previousValues.roas),
      unionProvenance(current.aggregates, ['spend_cents', 'revenue_cents']),
    ),
    buildKpiEntry(
      'conversion_rate',
      'Conversion rate',
      currentValues.conversionRate,
      'ratio',
      deltaPct(currentValues.conversionRate, previousValues.conversionRate),
      ga4Provenance,
    ),
  ];

  return kpiOverviewResponseSchema.parse({
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    date_range: range,
    kpis,
  });
}

interface RevenueSourceRow {
  source: string;
  metric_name: string;
  total: number;
}

/**
 * Revenue and customer counts grouped by acquisition source. The source
 * is the campaign name the CRM row was imported under (`source` column
 * in crm_revenue files); rows with no campaign are "Unattributed".
 * Sorted by revenue descending, then source name, for determinism.
 */
export function getRevenueBySource(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
): RevenueBySource {
  const range = dateRangeSchema.parse(dateRange);
  const scope = requireWorkspaceScope(db, workspaceId);
  const rows = db.$client
    .prepare(
      'SELECT COALESCE(c.name, ?) AS source, dm.metric_name AS metric_name, ' +
        'SUM(dm.metric_value) AS total FROM daily_metrics dm ' +
        'LEFT JOIN campaigns c ON c.id = dm.campaign_id AND c.workspace_id = dm.workspace_id ' +
        'WHERE dm.workspace_id = ? AND dm.is_demo = ? ' +
        'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
        "AND dm.metric_name IN ('revenue_cents', 'new_customers') " +
        'GROUP BY source, dm.metric_name',
    )
    .all(
      'Unattributed',
      scope.workspaceId,
      scope.isDemo,
      range.start_date,
      range.end_date,
    ) as RevenueSourceRow[];
  const bySource = new Map<string, { revenueCents: number; customers: number }>();
  for (const row of rows) {
    const entry = bySource.get(row.source) ?? { revenueCents: 0, customers: 0 };
    if (row.metric_name === 'revenue_cents') {
      entry.revenueCents = Math.round(row.total);
    } else {
      entry.customers = Math.round(row.total);
    }
    bySource.set(row.source, entry);
  }
  const sources = [...bySource.entries()]
    .map(([source, totals]) => ({
      source,
      revenue_cents: totals.revenueCents,
      customers: totals.customers,
    }))
    .sort((a, b) => b.revenue_cents - a.revenue_cents || a.source.localeCompare(b.source));
  return revenueBySourceSchema.parse({
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    date_range: range,
    sources,
  });
}

/** One day of spend/leads totals for the anomaly detector (P4). */
export interface DailySpendAndLeadsRow {
  date: string;
  /** Integer minor units spent that day (0 when no spend rows). */
  spendCents: number;
  /** Leads recorded that day (0 when no lead rows). */
  leads: number;
  /** Daily cost per lead; null when the day recorded zero leads. */
  cplCents: number | null;
  /** True when at least one spend or lead row exists for the day. */
  hasData: boolean;
}

interface DailyTotalRow {
  metric_date: string;
  metric_name: string;
  total: number;
}

/**
 * Daily spend/leads series over a date range, one entry per calendar
 * day (days without rows report 0 with hasData false). The anomaly
 * detector (P4) builds on these daily CPL values.
 */
export function getDailySpendAndLeads(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
): DailySpendAndLeadsRow[] {
  const range = dateRangeSchema.parse(dateRange);
  const scope = requireWorkspaceScope(db, workspaceId);
  const rows = db.$client
    .prepare(
      'SELECT dm.metric_date AS metric_date, dm.metric_name AS metric_name, ' +
        'SUM(dm.metric_value) AS total FROM daily_metrics dm ' +
        'WHERE dm.workspace_id = ? AND dm.is_demo = ? ' +
        'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
        "AND dm.metric_name IN ('spend_cents', 'leads') " +
        'GROUP BY dm.metric_date, dm.metric_name ORDER BY dm.metric_date',
    )
    .all(
      scope.workspaceId,
      scope.isDemo,
      range.start_date,
      range.end_date,
    ) as DailyTotalRow[];
  const byDate = new Map<string, { spendCents: number; leads: number }>();
  for (const row of rows) {
    const entry = byDate.get(row.metric_date) ?? { spendCents: 0, leads: 0 };
    if (row.metric_name === 'spend_cents') {
      entry.spendCents = Math.round(row.total);
    } else {
      entry.leads = Math.round(row.total);
    }
    byDate.set(row.metric_date, entry);
  }
  const series: DailySpendAndLeadsRow[] = [];
  const length = dayCount(range.start_date, range.end_date);
  for (let i = 0; i < length; i += 1) {
    const date = addDays(range.start_date, i);
    const entry = byDate.get(date);
    const spendCents = entry?.spendCents ?? 0;
    const leads = entry?.leads ?? 0;
    series.push({
      date,
      spendCents,
      leads,
      cplCents: leads > 0 ? spendCents / leads : null,
      hasData: entry !== undefined,
    });
  }
  return series;
}
