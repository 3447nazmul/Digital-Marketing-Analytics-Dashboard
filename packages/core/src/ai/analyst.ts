/**
 * AI analyst (plan section 4, rules R19–R23).
 *
 * Turns computed KPI deltas and deterministic anomalies into
 * plain-language explanations and weekly summaries. Every number in
 * every sentence comes from the P3 KPI engine or from anomaly data
 * supplied by the caller (P4 shapes) — never invented, never
 * benchmarked, never guessed (R19). When the Gemini call is
 * unavailable (no consent, no key, quota), the deterministic
 * template below is the answer, labelled with the honest ai_status
 * (R21). When data is missing, the explanation says so and names the
 * import that would fill the gap (R20).
 */
import type { AppDatabase } from '../db/client';
import { getWorkspaceMode } from '../db/demo-guard';
import { logActivity } from '../activity/logger';
import type { Anomaly } from '../schemas/alerts';
import {
  aiStatusSchema,
  type AiStatus,
} from '../schemas/api';
import {
  dateRangeSchema,
  kpiKeySchema,
  type Channel,
  type DateRange,
  type KpiKey,
  type MetricUnit,
} from '../schemas/shared';
import type { DiagnosticValue, KpiValue } from '../schemas/kpi';
import { getChannelReport, getEcommerceOverlay } from '../kpi/channels';
import { getOverviewKpis, previousDateRange } from '../kpi/engine';
import {
  formatDelta,
  formatKpiValue,
  METRIC_CHANNEL_HINTS,
  readWorkspaceContext,
} from './context';
import { getDefaultGeminiClient, type GeminiClient } from './gemini-client';
import { stripPii, stripPiiDeep } from './privacy-filter';

export interface GroundedMetric {
  key: string;
  value: number | null;
  source: string;
}

export interface AnalystExplanation {
  workspace_id: string;
  data_mode: 'demo' | 'real';
  metric_key: KpiKey;
  date_range: DateRange;
  explanation: string;
  ai_status: AiStatus;
  grounded_metrics: GroundedMetric[];
  delta_pct: number | null;
  source_labels: string[];
  batch_ids: string[];
}

export interface WeeklySummary {
  workspace_id: string;
  data_mode: 'demo' | 'real';
  date_range: DateRange;
  summary: string;
  ai_status: AiStatus;
  grounded_metrics: GroundedMetric[];
}

export interface AnalystOptions {
  /** Injected client (tests) — defaults to the environment client. */
  gemini?: GeminiClient;
  /** Deterministic anomalies supplied by the caller (P4 shapes). */
  anomalies?: Anomaly[];
  /** Actor recorded in the activity log; defaults to "ai-layer". */
  actorId?: string;
}

/** One resolved metric value, current + previous period, with provenance. */
export interface ResolvedMetric {
  label: string;
  key: KpiKey;
  value: number | null;
  previousValue: number | null;
  deltaPct: number | null;
  unit: MetricUnit;
  currency?: string;
  sourceLabels: string[];
  batchIds: string[];
  /** True for diagnostics (e.g. email open rate): never a KPI card. */
  isDiagnostic: boolean;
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

function fromKpiValue(
  entry: KpiValue,
  previous: KpiValue | undefined,
): ResolvedMetric {
  return {
    label: entry.label,
    key: entry.key,
    value: entry.value,
    previousValue: previous?.value ?? null,
    deltaPct: entry.delta_pct,
    unit: entry.unit,
    currency: entry.currency,
    sourceLabels: entry.source_labels,
    batchIds: entry.batch_ids,
    isDiagnostic: false,
  };
}

function fromDiagnostic(entry: DiagnosticValue): ResolvedMetric {
  return {
    label: entry.label,
    key: entry.key,
    value: entry.value,
    previousValue: null,
    deltaPct: null,
    unit: entry.unit,
    currency: undefined,
    sourceLabels: [],
    batchIds: [],
    isDiagnostic: true,
  };
}

/**
 * Resolve any frozen KPI key to its current + previous values using the
 * P3 engine (overview, channel reports, e-commerce overlay). Returns
 * null only when no report produces the key — every frozen key is
 * covered, so null means a contract gap, not missing data.
 */
export function resolveMetricValue(
  db: AppDatabase,
  workspaceId: string,
  metricKey: KpiKey,
  dateRange: DateRange,
): ResolvedMetric | null {
  const previousRange = previousDateRange(dateRange);
  const overview = getOverviewKpis(db, workspaceId, dateRange);
  const previousOverview = getOverviewKpis(db, workspaceId, previousRange);
  const overviewEntry = overview.kpis.find((kpi) => kpi.key === metricKey);
  if (overviewEntry !== undefined) {
    const previousEntry = previousOverview.kpis.find(
      (kpi) => kpi.key === metricKey,
    );
    return fromKpiValue(overviewEntry, previousEntry);
  }
  for (const channel of ALL_CHANNELS) {
    const report = getChannelReport(db, workspaceId, channel, dateRange);
    const entry = report.kpis.find((kpi) => kpi.key === metricKey);
    if (entry !== undefined) {
      const previousReport = getChannelReport(
        db,
        workspaceId,
        channel,
        previousRange,
      );
      const previousEntry = previousReport.kpis.find(
        (kpi) => kpi.key === metricKey,
      );
      return fromKpiValue(entry, previousEntry);
    }
    const diagnostic = report.diagnostics.find(
      (item) => item.key === metricKey,
    );
    if (diagnostic !== undefined) {
      return fromDiagnostic(diagnostic);
    }
  }
  const overlay = getEcommerceOverlay(db, workspaceId, dateRange);
  const overlayEntry = overlay.kpis.find((kpi) => kpi.key === metricKey);
  if (overlayEntry !== undefined) {
    const previousOverlay = getEcommerceOverlay(db, workspaceId, previousRange);
    const previousEntry = previousOverlay.kpis.find(
      (kpi) => kpi.key === metricKey,
    );
    return fromKpiValue(overlayEntry, previousEntry);
  }
  return null;
}

function anomalySentences(anomalies: Anomaly[]): string {
  if (anomalies.length === 0) {
    return '';
  }
  const lines = anomalies.map(
    (anomaly) =>
      `${anomaly.plain_explanation} (observed ${anomaly.observed_value}, ` +
      `28-day baseline median ${anomaly.baseline_median}, z-score ${anomaly.z_score.toFixed(1)}, ${anomaly.date}).`,
  );
  return ` Anomalies detected in this period: ${lines.join(' ')}`;
}

function buildChangeExplanation(
  ctx: ReturnType<typeof readWorkspaceContext>,
  resolved: ResolvedMetric,
  dateRange: DateRange,
  anomalies: Anomaly[],
): string {
  const rangeText = `${dateRange.start_date} to ${dateRange.end_date}`;
  const currentText = formatKpiValue(resolved.value, resolved.unit, resolved.currency);
  if (resolved.value === null) {
    return (
      `${resolved.label} cannot be computed for ${rangeText} because the ` +
      `workspace has no usable data for it. Import ${METRIC_CHANNEL_HINTS[resolved.key]} ` +
      `to answer this. The data shown is ${ctx.dataMode} data.`
    );
  }
  const previousText = formatKpiValue(
    resolved.previousValue,
    resolved.unit,
    resolved.currency,
  );
  const direction =
    resolved.deltaPct === null
      ? 'No previous-period comparison is available.'
      : resolved.deltaPct > 0
        ? `That is up ${formatDelta(resolved.deltaPct)} from ${previousText} in the previous equal-length period.`
        : resolved.deltaPct < 0
          ? `That is down ${formatDelta(resolved.deltaPct)} from ${previousText} in the previous equal-length period.`
          : `That is unchanged from ${previousText} in the previous equal-length period.`;
  const sources =
    resolved.sourceLabels.length > 0
      ? ` Sources: ${resolved.sourceLabels.join(', ')}.`
      : '';
  const diagnosticNote = resolved.isDiagnostic
    ? ' This is a diagnostic value, not a KPI.'
    : '';
  return (
    `${resolved.label} was ${currentText} from ${rangeText}. ${direction}${sources}${diagnosticNote}` +
    anomalySentences(anomalies) +
    ` Data mode: ${ctx.dataMode}.`
  );
}

const ANALYST_SYSTEM_PROMPT =
  'You are a plain-language marketing analyst. Explain the change below ' +
  'using ONLY the numbers given. Do not invent numbers, benchmarks, ' +
  'causes, or recommendations. Write short sentences in plain business ' +
  'language. If a value is null, say the data is missing.';

function logAiAttempt(
  db: AppDatabase,
  ctx: ReturnType<typeof readWorkspaceContext>,
  action: string,
  status: 'success' | 'skipped_quota' | 'blocked_policy',
  summary: string,
  actorId: string,
  aiStatus: AiStatus,
): void {
  logActivity(db, {
    workspaceId: ctx.workspaceId,
    actorType: 'user',
    actorId,
    action,
    status,
    summary,
    metadata: { ai_status: aiStatus },
  });
}

/**
 * Explain one metric's change between a period and the previous
 * equal-length period. PII is stripped from the AI prompt payload
 * (R23); the AI call is skipped entirely without workspace consent.
 */
export async function explainChange(
  db: AppDatabase,
  workspaceId: string,
  metricKey: KpiKey,
  dateRange: DateRange,
  options: AnalystOptions = {},
): Promise<AnalystExplanation> {
  const key = kpiKeySchema.parse(metricKey);
  const range = dateRangeSchema.parse(dateRange);
  const ctx = readWorkspaceContext(db, workspaceId);
  // Throws WorkspaceNotFoundError for unknown ids, like every engine.
  getWorkspaceMode(db, workspaceId);
  const resolved = resolveMetricValue(db, workspaceId, key, range);
  const anomalies = options.anomalies ?? [];
  const actorId = options.actorId ?? 'ai-layer';

  const base = {
    workspace_id: workspaceId,
    data_mode: ctx.dataMode,
    metric_key: key,
    date_range: range,
    delta_pct: resolved?.deltaPct ?? null,
    source_labels: resolved?.sourceLabels ?? [],
    batch_ids: resolved?.batchIds ?? [],
  };

  if (resolved === null) {
    const explanation =
      `${key} is not produced by any report for this workspace. ` +
      `No data is available for ${range.start_date} to ${range.end_date}.`;
    return {
      ...base,
      explanation,
      ai_status: 'skipped',
      grounded_metrics: [
        { key, value: null, source: 'no imported source recorded' },
      ],
    };
  }

  const grounded: GroundedMetric[] = [
    {
      key,
      value: resolved.value,
      source:
        resolved.sourceLabels.length > 0
          ? resolved.sourceLabels.join(', ')
          : 'no imported source recorded',
    },
  ];
  const deterministic = buildChangeExplanation(ctx, resolved, range, anomalies);

  // Nothing to narrate: a null value means missing data, and the
  // deterministic message already says so (R20). The AI call is
  // skipped so no narration can overwrite the honest message.
  if (resolved.value === null) {
    return {
      ...base,
      explanation: deterministic,
      ai_status: 'skipped',
      grounded_metrics: grounded,
    };
  }

  if (!ctx.aiDataConsent) {
    logAiAttempt(
      db,
      ctx,
      'ai.explain_change',
      'blocked_policy',
      'AI narration skipped: workspace ai_data_consent is off.',
      actorId,
      'skipped',
    );
    return { ...base, explanation: deterministic, ai_status: 'skipped', grounded_metrics: grounded };
  }

  const client = options.gemini ?? getDefaultGeminiClient();
  const payload = stripPiiDeep({
    metric: key,
    label: resolved.label,
    value: resolved.value,
    previous_value: resolved.previousValue,
    delta_pct: resolved.deltaPct,
    unit: resolved.unit,
    date_range: range,
    sources: resolved.sourceLabels,
    anomalies: anomalies.map((anomaly) => ({
      channel: anomaly.channel,
      kpi_key: anomaly.kpi_key,
      severity: anomaly.severity,
      observed_value: anomaly.observed_value,
      baseline_median: anomaly.baseline_median,
      z_score: anomaly.z_score,
      date: anomaly.date,
      plain_explanation: anomaly.plain_explanation,
    })),
  });
  const prompt = `${ANALYST_SYSTEM_PROMPT}\n\n${JSON.stringify(payload)}`;
  const result = await client.generateText(prompt);
  if (result.status === 'generated' && result.text !== null) {
    const clean = stripPii(result.text).text;
    logAiAttempt(
      db,
      ctx,
      'ai.explain_change',
      'success',
      'AI explanation generated from workspace numbers.',
      actorId,
      'generated',
    );
    return {
      ...base,
      explanation: clean,
      ai_status: aiStatusSchema.parse('generated'),
      grounded_metrics: grounded,
    };
  }
  logAiAttempt(
    db,
    ctx,
    'ai.explain_change',
    'skipped_quota',
    `AI explanation fell back to the deterministic summary (reason: ${result.fallbackReason ?? 'unknown'}).`,
    actorId,
    'fallback_no_quota',
  );
  return {
    ...base,
    explanation: deterministic,
    ai_status: aiStatusSchema.parse('fallback_no_quota'),
    grounded_metrics: grounded,
  };
}

function buildWeeklySummaryText(
  ctx: ReturnType<typeof readWorkspaceContext>,
  overview: ReturnType<typeof getOverviewKpis>,
  previous: ReturnType<typeof getOverviewKpis>,
  anomalies: Anomaly[],
): string {
  const range = overview.date_range;
  const lines: string[] = [
    `Weekly summary for ${ctx.name} (${range.start_date} to ${range.end_date}).`,
  ];
  const previousByKey = new Map(previous.kpis.map((kpi) => [kpi.key, kpi]));
  for (const kpi of overview.kpis) {
    const previousKpi = previousByKey.get(kpi.key);
    const currentText = formatKpiValue(kpi.value, kpi.unit, kpi.currency);
    if (kpi.value === null) {
      lines.push(
        `- ${kpi.label}: no data. Import ${METRIC_CHANNEL_HINTS[kpi.key]} to track it.`,
      );
      continue;
    }
    const previousText = formatKpiValue(
      previousKpi?.value ?? null,
      kpi.unit,
      kpi.currency,
    );
    const deltaText =
      kpi.delta_pct === null
        ? 'no previous-week comparison'
        : `${formatDelta(kpi.delta_pct)} vs ${previousText} last week`;
    lines.push(`- ${kpi.label}: ${currentText} (${deltaText}).`);
  }
  if (anomalies.length > 0) {
    lines.push(
      `Anomalies this week (${anomalies.length}):${anomalySentences(anomalies)}`,
    );
  } else {
    lines.push('No anomalies were supplied for this week.');
  }
  lines.push(`Data mode: ${ctx.dataMode}. All figures come from imported data only.`);
  return lines.join('\n');
}

/**
 * Weekly written summary for a workspace. Same honesty contract as
 * explainChange: deterministic numbers-first text, AI narration only
 * with consent and a working key, fallback labelled honestly.
 */
export async function generateWeeklySummary(
  db: AppDatabase,
  workspaceId: string,
  weekStart: string,
  weekEnd: string,
  options: AnalystOptions = {},
): Promise<WeeklySummary> {
  const range = dateRangeSchema.parse({ start_date: weekStart, end_date: weekEnd });
  const ctx = readWorkspaceContext(db, workspaceId);
  getWorkspaceMode(db, workspaceId);
  const overview = getOverviewKpis(db, workspaceId, range);
  const previous = getOverviewKpis(db, workspaceId, previousDateRange(range));
  const anomalies = options.anomalies ?? [];
  const actorId = options.actorId ?? 'ai-layer';

  const grounded: GroundedMetric[] = overview.kpis.map((kpi) => ({
    key: kpi.key,
    value: kpi.value,
    source:
      kpi.source_labels.length > 0
        ? kpi.source_labels.join(', ')
        : 'no imported source recorded',
  }));
  const deterministic = buildWeeklySummaryText(ctx, overview, previous, anomalies);
  const base = {
    workspace_id: workspaceId,
    data_mode: ctx.dataMode,
    date_range: range,
    grounded_metrics: grounded,
  };

  if (!ctx.aiDataConsent) {
    logAiAttempt(
      db,
      ctx,
      'ai.weekly_summary',
      'blocked_policy',
      'AI summary skipped: workspace ai_data_consent is off.',
      actorId,
      'skipped',
    );
    return { ...base, summary: deterministic, ai_status: 'skipped' };
  }

  const client = options.gemini ?? getDefaultGeminiClient();
  const payload = stripPiiDeep({
    workspace: ctx.name,
    date_range: range,
    kpis: overview.kpis,
    previous_kpis: previous.kpis,
    anomalies: anomalies.map((anomaly) => ({
      channel: anomaly.channel,
      kpi_key: anomaly.kpi_key,
      severity: anomaly.severity,
      observed_value: anomaly.observed_value,
      baseline_median: anomaly.baseline_median,
      z_score: anomaly.z_score,
      date: anomaly.date,
      plain_explanation: anomaly.plain_explanation,
    })),
  });
  const prompt =
    'You are a plain-language marketing analyst. Write a short weekly ' +
    'summary using ONLY the numbers given. Do not invent numbers, ' +
    'benchmarks, or causes. Use one bullet line per KPI.\n\n' +
    JSON.stringify(payload);
  const result = await client.generateText(prompt);
  if (result.status === 'generated' && result.text !== null) {
    logAiAttempt(
      db,
      ctx,
      'ai.weekly_summary',
      'success',
      'AI weekly summary generated from workspace numbers.',
      actorId,
      'generated',
    );
    return {
      ...base,
      summary: stripPii(result.text).text,
      ai_status: aiStatusSchema.parse('generated'),
    };
  }
  logAiAttempt(
    db,
    ctx,
    'ai.weekly_summary',
    'skipped_quota',
    `AI weekly summary fell back to the deterministic summary (reason: ${result.fallbackReason ?? 'unknown'}).`,
    actorId,
    'fallback_no_quota',
  );
  return {
    ...base,
    summary: deterministic,
    ai_status: aiStatusSchema.parse('fallback_no_quota'),
  };
}
