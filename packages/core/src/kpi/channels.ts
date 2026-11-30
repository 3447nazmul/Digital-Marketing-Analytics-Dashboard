/**
 * Per-channel KPI + diagnostic calculators (plan section 4).
 *
 * Strict KPI/diagnostic/signal split (R8/R9):
 * - KPI entries are the only values a channel may promote. Vanity
 *   metrics (followers, impressions, likes, reach) are classified
 *   `signal` in the ingestion catalog and never appear in a report.
 * - Email open rate is `diagnostic`-only (R9): it appears under
 *   diagnostics with metric_class "diagnostic", never as a KPI.
 * - Platform metrics keep distinct names (R7): GA4 `ga4_key_events`
 *   is never summed into Google Ads `google_ads_conversions`, and the
 *   SEO report's `ga4_organic_key_events` is read from ga4-channel rows
 *   under its own name, never mixed with SEO clicks.
 * - Ratio diagnostics (bounce rate, frequency, CPM, open rate, average
 *   position, CTR) aggregate as the unweighted mean of the stored daily
 *   values. Count diagnostics aggregate as sums.
 * - Derived KPIs (cost per result, conversion rate, ...) need rows for
 *   BOTH inputs and a denominator greater than zero; otherwise the
 *   value is null (never a guess, R11).
 * - Every KPI carries provenance (R10) and a period-over-period delta;
 *   diagnostics carry no delta (the frozen contract has no delta field
 *   for them).
 *
 * The e-commerce overlay is not a channel: it is computed from
 * revenue + ad spend across channels when both exist. The
 * new-vs-repeat split has no metric in the v1 catalog, so that KPI is
 * always null (insufficient data) until a later part adds the input.
 */
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import {
  channelSchema,
  dateRangeSchema,
  type Channel,
  type DateRange,
  type KpiKey,
  type MetricUnit,
} from '../schemas/shared';
import {
  channelReportSchema,
  diagnosticValueSchema,
  kpiValueSchema,
  type ChannelReport,
  type DiagnosticValue,
  type KpiValue,
} from '../schemas/kpi';
import {
  aggregateMetrics,
  deltaPct,
  previousDateRange,
  type MetricAggregate,
} from './engine';

/** A KPI computed as the sum of one stored metric. */
interface SumKpiDef {
  kind: 'sum';
  key: KpiKey;
  label: string;
  unit: MetricUnit;
  metricName: string;
  /** Channel the rows live in; defaults to the report's channel. */
  channel?: Channel;
}

/** A KPI computed as numerator / denominator from two stored metrics. */
interface RatioKpiDef {
  kind: 'ratio';
  key: KpiKey;
  label: string;
  unit: MetricUnit;
  numerator: string;
  denominator: string;
  /** Channel override for the numerator rows. */
  numeratorChannel?: Channel;
  /** Channel override for the denominator rows. */
  denominatorChannel?: Channel;
}

type KpiDef = SumKpiDef | RatioKpiDef;

/** A non-KPI value shown under a channel's KPIs. */
interface DiagnosticDef {
  key: KpiKey;
  label: string;
  unit: MetricUnit;
  metricName: string;
  aggregate: 'sum' | 'mean';
  /** Channel the rows live in; defaults to the report's channel. */
  channel?: Channel;
}

interface ChannelDef {
  kpis: readonly KpiDef[];
  diagnostics: readonly DiagnosticDef[];
}

const CHANNEL_DEFS: Record<Channel, ChannelDef> = {
  ga4: {
    kpis: [
      {
        kind: 'sum',
        key: 'ga4_key_events',
        label: 'Key events',
        unit: 'count',
        metricName: 'ga4_key_events',
      },
      {
        kind: 'ratio',
        key: 'ga4_conversion_rate',
        label: 'Conversion rate',
        unit: 'ratio',
        numerator: 'ga4_key_events',
        denominator: 'sessions',
      },
    ],
    diagnostics: [
      {
        key: 'ga4_key_events',
        label: 'Sessions',
        unit: 'count',
        metricName: 'sessions',
        aggregate: 'sum',
      },
      {
        key: 'ga4_key_events',
        label: 'Bounce rate',
        unit: 'ratio',
        metricName: 'bounce_rate',
        aggregate: 'mean',
      },
    ],
  },
  google_ads: {
    kpis: [
      {
        kind: 'sum',
        key: 'google_ads_conversions',
        label: 'Conversions',
        unit: 'count',
        metricName: 'google_ads_conversions',
      },
      {
        kind: 'ratio',
        key: 'google_ads_cost_per_qualified_conversion',
        label: 'Cost per qualified conversion',
        unit: 'currency_cents',
        numerator: 'spend_cents',
        denominator: 'google_ads_conversions',
      },
    ],
    diagnostics: [],
  },
  meta_ads: {
    kpis: [
      {
        kind: 'sum',
        key: 'meta_results',
        label: 'Results',
        unit: 'count',
        metricName: 'meta_results',
      },
      {
        kind: 'ratio',
        key: 'meta_cost_per_result',
        label: 'Cost per result',
        unit: 'currency_cents',
        numerator: 'spend_cents',
        denominator: 'meta_results',
      },
    ],
    diagnostics: [
      {
        key: 'meta_cost_per_result',
        label: 'Frequency',
        unit: 'ratio',
        metricName: 'frequency',
        aggregate: 'mean',
      },
      {
        key: 'meta_cost_per_result',
        label: 'Cost per 1,000 impressions (CPM)',
        unit: 'currency_cents',
        metricName: 'meta_cpm',
        aggregate: 'mean',
      },
    ],
  },
  social: {
    kpis: [
      {
        kind: 'ratio',
        key: 'linkedin_cost_per_qualified_lead',
        label: 'Cost per qualified lead',
        unit: 'currency_cents',
        numerator: 'spend_cents',
        denominator: 'linkedin_leads',
      },
    ],
    diagnostics: [],
  },
  email: {
    kpis: [
      {
        kind: 'sum',
        key: 'email_unique_clicks',
        label: 'Unique clicks',
        unit: 'count',
        metricName: 'email_unique_clicks',
      },
      {
        kind: 'sum',
        key: 'email_conversions',
        label: 'Conversions',
        unit: 'count',
        metricName: 'email_conversions',
      },
      {
        kind: 'sum',
        key: 'email_unsubscribes',
        label: 'Unsubscribes',
        unit: 'count',
        metricName: 'email_unsubscribes',
      },
    ],
    diagnostics: [
      {
        key: 'email_open_rate',
        label: 'Sends',
        unit: 'count',
        metricName: 'email_sends',
        aggregate: 'sum',
      },
      {
        key: 'email_open_rate',
        label: 'Opens',
        unit: 'count',
        metricName: 'email_opens',
        aggregate: 'sum',
      },
      {
        key: 'email_open_rate',
        label: 'Open rate (diagnostic only)',
        unit: 'ratio',
        metricName: 'email_open_rate',
        aggregate: 'mean',
      },
    ],
  },
  seo: {
    kpis: [
      {
        kind: 'sum',
        key: 'seo_non_brand_organic_clicks',
        label: 'Non-brand organic clicks',
        unit: 'count',
        metricName: 'seo_non_brand_organic_clicks',
      },
      {
        kind: 'sum',
        key: 'ga4_organic_key_events',
        label: 'Organic key events',
        unit: 'count',
        metricName: 'ga4_organic_key_events',
        channel: 'ga4',
      },
    ],
    diagnostics: [
      {
        key: 'seo_non_brand_organic_clicks',
        label: 'Average position',
        unit: 'ratio',
        metricName: 'seo_avg_position',
        aggregate: 'mean',
      },
      {
        key: 'seo_non_brand_organic_clicks',
        label: 'Click-through rate',
        unit: 'ratio',
        metricName: 'seo_ctr',
        aggregate: 'mean',
      },
    ],
  },
  crm_revenue: {
    kpis: [
      {
        kind: 'sum',
        key: 'leads',
        label: 'Leads',
        unit: 'count',
        metricName: 'leads',
      },
      {
        kind: 'sum',
        key: 'revenue_by_source',
        label: 'Revenue',
        unit: 'currency_cents',
        metricName: 'revenue_cents',
      },
    ],
    diagnostics: [],
  },
};

/**
 * Diagnostic entries carry a `key` only because the frozen contract
 * requires one. The key is a placeholder naming the KPI family the
 * diagnostic belongs to; the label is what the UI shows. Diagnostics
 * are never KPI cards (R8/R9).
 */

function aggregateForChannels(
  db: AppDatabase,
  scope: ReturnType<typeof requireWorkspaceScope>,
  channels: readonly Channel[],
  metricNames: readonly string[],
  startDate: string,
  endDate: string,
): Map<string, Map<string, MetricAggregate>> {
  const byChannel = new Map<string, Map<string, MetricAggregate>>();
  for (const channel of channels) {
    byChannel.set(
      channel,
      aggregateMetrics(db, scope, {
        metricNames,
        channels: [channel],
        startDate,
        endDate,
      }),
    );
  }
  return byChannel;
}

function aggFor(
  byChannel: Map<string, Map<string, MetricAggregate>>,
  channel: Channel,
  metricName: string,
): MetricAggregate | undefined {
  return byChannel.get(channel)?.get(metricName);
}

function unionChannelProvenance(
  byChannel: Map<string, Map<string, MetricAggregate>>,
  parts: ReadonlyArray<{ channel: Channel; metricName: string }>,
): { batchIds: string[]; sourceLabels: string[] } {
  const batchIds = new Set<string>();
  const sourceLabels = new Set<string>();
  for (const part of parts) {
    const agg = aggFor(byChannel, part.channel, part.metricName);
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

function sumValue(
  byChannel: Map<string, Map<string, MetricAggregate>>,
  channel: Channel,
  metricName: string,
): number | null {
  const agg = aggFor(byChannel, channel, metricName);
  if (agg === undefined || agg.rowCount === 0) {
    return null;
  }
  return agg.sum;
}

function ratioValue(
  byChannel: Map<string, Map<string, MetricAggregate>>,
  numeratorChannel: Channel,
  numerator: string,
  denominatorChannel: Channel,
  denominator: string,
): number | null {
  const num = sumValue(byChannel, numeratorChannel, numerator);
  const den = sumValue(byChannel, denominatorChannel, denominator);
  if (num === null || den === null || den === 0) {
    return null;
  }
  return num / den;
}

function computeKpi(
  def: KpiDef,
  reportChannel: Channel,
  current: Map<string, Map<string, MetricAggregate>>,
  previous: Map<string, Map<string, MetricAggregate>>,
  currency: string | undefined,
): KpiValue {
  let value: number | null;
  let previousValue: number | null;
  let provenance: { batchIds: string[]; sourceLabels: string[] };
  if (def.kind === 'sum') {
    const channel = def.channel ?? reportChannel;
    value = sumValue(current, channel, def.metricName);
    previousValue = sumValue(previous, channel, def.metricName);
    provenance = unionChannelProvenance(current, [{ channel, metricName: def.metricName }]);
  } else {
    const numChannel = def.numeratorChannel ?? reportChannel;
    const denChannel = def.denominatorChannel ?? reportChannel;
    value = ratioValue(current, numChannel, def.numerator, denChannel, def.denominator);
    previousValue = ratioValue(
      previous,
      numChannel,
      def.numerator,
      denChannel,
      def.denominator,
    );
    provenance = unionChannelProvenance(current, [
      { channel: numChannel, metricName: def.numerator },
      { channel: denChannel, metricName: def.denominator },
    ]);
  }
  return kpiValueSchema.parse({
    key: def.key,
    label: def.label,
    value,
    unit: def.unit,
    ...(def.unit === 'currency_cents' && currency !== undefined ? { currency } : {}),
    delta_pct: deltaPct(value, previousValue),
    metric_class: 'kpi_input',
    source_labels: provenance.sourceLabels,
    batch_ids: provenance.batchIds,
  });
}

function computeDiagnostic(
  def: DiagnosticDef,
  reportChannel: Channel,
  current: Map<string, Map<string, MetricAggregate>>,
): DiagnosticValue {
  const channel = def.channel ?? reportChannel;
  const agg = aggFor(current, channel, def.metricName);
  let value: number | null = null;
  if (agg !== undefined && agg.rowCount > 0) {
    value = def.aggregate === 'sum' ? agg.sum : agg.sum / agg.rowCount;
  }
  return diagnosticValueSchema.parse({
    key: def.key,
    label: def.label,
    value,
    unit: def.unit,
    metric_class: 'diagnostic',
  });
}

function readWorkspaceCurrency(db: AppDatabase, workspaceId: string): string {
  const row = db.$client
    .prepare('SELECT currency FROM workspaces WHERE id = ?')
    .get(workspaceId) as { currency: string } | undefined;
  if (row === undefined) {
    throw new Error(`workspace not found: ${workspaceId}`);
  }
  return row.currency;
}

/**
 * Per-channel report: the channel's KPIs plus its diagnostics, for a
 * workspace and date range. Signals (vanity metrics) never appear.
 * The SEO report reads `ga4_organic_key_events` from ga4-channel rows
 * under its own metric name (R7).
 */
export function getChannelReport(
  db: AppDatabase,
  workspaceId: string,
  channel: Channel,
  dateRange: DateRange,
): ChannelReport {
  const parsedChannel = channelSchema.parse(channel);
  const range = dateRangeSchema.parse(dateRange);
  const scope = requireWorkspaceScope(db, workspaceId);
  const currency = readWorkspaceCurrency(db, workspaceId);
  const def = CHANNEL_DEFS[parsedChannel];

  const channelsNeeded = new Set<Channel>([parsedChannel]);
  const metricNames = new Set<string>();
  for (const kpi of def.kpis) {
    if (kpi.kind === 'sum') {
      metricNames.add(kpi.metricName);
      channelsNeeded.add(kpi.channel ?? parsedChannel);
    } else {
      metricNames.add(kpi.numerator);
      metricNames.add(kpi.denominator);
      channelsNeeded.add(kpi.numeratorChannel ?? parsedChannel);
      channelsNeeded.add(kpi.denominatorChannel ?? parsedChannel);
    }
  }
  for (const diagnostic of def.diagnostics) {
    metricNames.add(diagnostic.metricName);
    channelsNeeded.add(diagnostic.channel ?? parsedChannel);
  }

  const previousRange = previousDateRange(range);
  const current = aggregateForChannels(
    db,
    scope,
    [...channelsNeeded],
    [...metricNames],
    range.start_date,
    range.end_date,
  );
  const previous = aggregateForChannels(
    db,
    scope,
    [...channelsNeeded],
    [...metricNames],
    previousRange.start_date,
    previousRange.end_date,
  );

  const kpis = def.kpis.map((kpiDef) =>
    computeKpi(kpiDef, parsedChannel, current, previous, currency),
  );
  const diagnostics = def.diagnostics.map((diagnosticDef) =>
    computeDiagnostic(diagnosticDef, parsedChannel, current),
  );

  return channelReportSchema.parse({
    channel: parsedChannel,
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    date_range: range,
    kpis,
    diagnostics,
  });
}

/** E-commerce overlay response (no frozen schema; each KPI is validated). */
export interface EcommerceOverlay {
  workspace_id: string;
  data_mode: 'demo' | 'real';
  date_range: DateRange;
  kpis: KpiValue[];
}

/**
 * E-commerce overlay: margin after ad spend (revenue minus ad spend)
 * and the new-vs-repeat customer split. The split has no input metric
 * in the v1 catalog, so it is always null until a later part adds one;
 * margin is null unless both revenue and spend rows exist.
 */
export function getEcommerceOverlay(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
): EcommerceOverlay {
  const range = dateRangeSchema.parse(dateRange);
  const scope = requireWorkspaceScope(db, workspaceId);
  const currency = readWorkspaceCurrency(db, workspaceId);
  const previousRange = previousDateRange(range);

  const query = (
    startDate: string,
    endDate: string,
  ): { revenue: number | null; spend: number | null; provenance: { batchIds: string[]; sourceLabels: string[] } } => {
    const aggregates = aggregateMetrics(db, scope, {
      metricNames: ['revenue_cents', 'spend_cents', 'new_customers'],
      startDate,
      endDate,
    });
    const revenueAgg = aggregates.get('revenue_cents');
    const spendAgg = aggregates.get('spend_cents');
    const batchIds = new Set<string>();
    const sourceLabels = new Set<string>();
    for (const agg of [revenueAgg, spendAgg]) {
      if (agg !== undefined) {
        for (const id of agg.batchIds) {
          batchIds.add(id);
        }
        for (const label of agg.sourceLabels) {
          sourceLabels.add(label);
        }
      }
    }
    return {
      revenue:
        revenueAgg !== undefined && revenueAgg.rowCount > 0 ? revenueAgg.sum : null,
      spend: spendAgg !== undefined && spendAgg.rowCount > 0 ? spendAgg.sum : null,
      provenance: { batchIds: [...batchIds], sourceLabels: [...sourceLabels] },
    };
  };

  const current = query(range.start_date, range.end_date);
  const previous = query(previousRange.start_date, previousRange.end_date);
  const margin =
    current.revenue !== null && current.spend !== null
      ? current.revenue - current.spend
      : null;
  const previousMargin =
    previous.revenue !== null && previous.spend !== null
      ? previous.revenue - previous.spend
      : null;

  const kpis: KpiValue[] = [
    kpiValueSchema.parse({
      key: 'margin_after_ad_spend',
      label: 'Margin after ad spend',
      value: margin,
      unit: 'currency_cents',
      currency,
      delta_pct: deltaPct(margin, previousMargin),
      metric_class: 'kpi_input',
      source_labels: current.provenance.sourceLabels,
      batch_ids: current.provenance.batchIds,
    }),
    kpiValueSchema.parse({
      key: 'new_vs_repeat_customers',
      label: 'New vs repeat customers',
      value: null,
      unit: 'ratio',
      delta_pct: null,
      metric_class: 'kpi_input',
      source_labels: [],
      batch_ids: [],
    }),
  ];

  return {
    workspace_id: workspaceId,
    data_mode: scope.dataMode,
    date_range: range,
    kpis,
  };
}
