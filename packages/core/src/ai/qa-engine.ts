/**
 * Plain-language Q&A (plan section 4, rules R19–R21).
 *
 * The question is translated into a bounded, read-only plan against
 * the P3 KPI engine — a fixed set of intents matched by keywords.
 * The model NEVER writes SQL and NEVER sees raw rows: it only ever
 * narrates the exact numbers the engine returned (R19). When the
 * data is missing, the answer says so and names the import that
 * would fill the gap (R20). AI narration is optional polish on top
 * of a deterministic answer; without consent or a working key the
 * deterministic answer ships with the honest ai_status (R21).
 */
import type { AppDatabase } from '../db/client';
import { getWorkspaceMode, requireWorkspaceScope } from '../db/demo-guard';
import { logActivity } from '../activity/logger';
import type { Anomaly } from '../schemas/alerts';
import {
  aiAskResponseSchema,
  aiStatusSchema,
  type AiAskResponse,
} from '../schemas/api';
import {
  dateRangeSchema,
  kpiKeySchema,
  type Channel,
  type DateRange,
  type KpiKey,
} from '../schemas/shared';
import { getRevenueBySource } from '../kpi/engine';
import { computeSpendPacing } from '../kpi/pacing';
import { aggregateMetrics } from '../kpi/engine';
import {
  addDaysToDate,
  formatDelta,
  formatKpiValue,
  formatMoney,
  METRIC_CHANNEL_HINTS,
  readWorkspaceContext,
} from './context';
import { getDefaultGeminiClient, type GeminiClient } from './gemini-client';
import { stripPii, stripPiiDeep } from './privacy-filter';
import { resolveMetricValue, type GroundedMetric } from './analyst';

export interface QaOptions {
  /** Injected client (tests) — defaults to the environment client. */
  gemini?: GeminiClient;
  /** Deterministic anomalies supplied by the caller (P4 shapes). */
  anomalies?: Anomaly[];
  /** Actor recorded in the activity log; defaults to "ai-layer". */
  actorId?: string;
}

type QuestionIntent =
  | { kind: 'kpi'; kpiKey: KpiKey; channel?: Channel }
  | { kind: 'revenue-by-source' }
  | { kind: 'spend' }
  | { kind: 'comparison'; kpiKey: KpiKey; channel?: Channel }
  | { kind: 'unknown' };

interface KeywordRule {
  phrases: readonly string[];
  kpiKey: KpiKey;
  channel?: Channel;
}

/**
 * Keyword rules, longest phrases first so "cost per qualified
 * conversion" wins over "conversions". Order matters: check these
 * before the generic fallbacks.
 */
const KEYWORD_RULES: readonly KeywordRule[] = [
  { phrases: ['cost per qualified conversion'], kpiKey: 'google_ads_cost_per_qualified_conversion', channel: 'google_ads' },
  { phrases: ['cost per qualified lead'], kpiKey: 'linkedin_cost_per_qualified_lead', channel: 'social' },
  { phrases: ['cost per result'], kpiKey: 'meta_cost_per_result', channel: 'meta_ads' },
  { phrases: ['cost per lead', 'cpl'], kpiKey: 'cpl' },
  { phrases: ['cost per customer', 'cac'], kpiKey: 'cac' },
  { phrases: ['lead-to-customer', 'lead to customer'], kpiKey: 'lead_to_customer_rate' },
  { phrases: ['return on ad spend', 'roas'], kpiKey: 'roas' },
  { phrases: ['organic key events'], kpiKey: 'ga4_organic_key_events', channel: 'ga4' },
  { phrases: ['key events'], kpiKey: 'ga4_key_events', channel: 'ga4' },
  { phrases: ['non-brand organic clicks', 'organic clicks'], kpiKey: 'seo_non_brand_organic_clicks', channel: 'seo' },
  { phrases: ['unique clicks'], kpiKey: 'email_unique_clicks', channel: 'email' },
  { phrases: ['unsubscribes', 'unsubscribe'], kpiKey: 'email_unsubscribes', channel: 'email' },
  { phrases: ['open rate'], kpiKey: 'email_open_rate', channel: 'email' },
  { phrases: ['conversion rate'], kpiKey: 'conversion_rate' },
  { phrases: ['conversions'], kpiKey: 'google_ads_conversions', channel: 'google_ads' },
  { phrases: ['results'], kpiKey: 'meta_results', channel: 'meta_ads' },
  { phrases: ['margin'], kpiKey: 'margin_after_ad_spend' },
  { phrases: ['revenue'], kpiKey: 'revenue_by_source' },
  { phrases: ['leads', 'lead'], kpiKey: 'leads' },
  { phrases: ['pacing'], kpiKey: 'spend_vs_budget_pacing' },
];

const COMPARISON_MARKERS = [
  'why',
  'fell',
  'fall',
  'fallen',
  'drop',
  'dropped',
  'down',
  'decrease',
  'decreased',
  'rose',
  'risen',
  'rise',
  'increase',
  'increased',
  'change',
  'changed',
  'worse',
  'better',
];

const CHANNEL_WORDS: ReadonlyArray<{ words: readonly string[]; channel: Channel }> = [
  { words: ['meta', 'facebook', 'instagram'], channel: 'meta_ads' },
  { words: ['google ads', 'google ad'], channel: 'google_ads' },
  { words: ['ga4', 'analytics', 'website'], channel: 'ga4' },
  { words: ['email', 'newsletter', 'mailchimp'], channel: 'email' },
  { words: ['seo', 'search console', 'organic search'], channel: 'seo' },
  { words: ['linkedin', 'social'], channel: 'social' },
];

function detectChannel(normalized: string): Channel | undefined {
  for (const entry of CHANNEL_WORDS) {
    for (const word of entry.words) {
      if (normalized.includes(word)) {
        return entry.channel;
      }
    }
  }
  return undefined;
}

/** Translate a question into one bounded intent. Never returns SQL. */
export function planQuestion(question: string): QuestionIntent {
  const normalized = question.toLowerCase();
  const isComparison = COMPARISON_MARKERS.some((marker) =>
    normalized.includes(marker),
  );
  // Source-breakdown questions go to the grouped intent before the
  // generic "revenue" keyword rule claims them.
  if (
    normalized.includes('which source') ||
    normalized.includes('revenue by source') ||
    normalized.includes('where does revenue come from')
  ) {
    return { kind: 'revenue-by-source' };
  }
  for (const rule of KEYWORD_RULES) {
    for (const phrase of rule.phrases) {
      if (normalized.includes(phrase)) {
        if (isComparison) {
          return { kind: 'comparison', kpiKey: rule.kpiKey, channel: rule.channel };
        }
        return { kind: 'kpi', kpiKey: rule.kpiKey, channel: rule.channel };
      }
    }
  }
  if (
    normalized.includes('spend') ||
    normalized.includes('spent') ||
    normalized.includes('budget')
  ) {
    return { kind: 'spend' };
  }
  const channel = detectChannel(normalized);
  if (channel !== undefined && isComparison) {
    return { kind: 'comparison', kpiKey: 'cpl', channel };
  }
  return { kind: 'unknown' };
}

const ANSWERABLE_TOPICS =
  'cost per lead, leads, revenue, return on ad spend, spend vs budget, ' +
  'channel results (Meta, Google Ads, GA4, email, SEO), or why a number changed';

/** Latest metric date in the workspace, or null when nothing imported. */
function latestMetricDate(db: AppDatabase, workspaceId: string): string | null {
  const scope = requireWorkspaceScope(db, workspaceId);
  const row = db.$client
    .prepare(
      'SELECT MAX(metric_date) AS max_date FROM daily_metrics ' +
        'WHERE workspace_id = ? AND is_demo = ?',
    )
    .get(scope.workspaceId, scope.isDemo) as { max_date: string | null } | undefined;
  return row?.max_date ?? null;
}

/** Default range: the 30 days ending on the latest imported date. */
function defaultDateRange(db: AppDatabase, workspaceId: string): DateRange | null {
  const latest = latestMetricDate(db, workspaceId);
  if (latest === null) {
    return null;
  }
  return {
    start_date: addDaysToDate(latest, -29),
    end_date: latest,
  };
}

function missingDataAnswer(
  key: KpiKey,
  range: DateRange,
  ctx: ReturnType<typeof readWorkspaceContext>,
): string {
  return (
    `I cannot answer that: the workspace has no usable data for this ` +
    `from ${range.start_date} to ${range.end_date}. Import ` +
    `${METRIC_CHANNEL_HINTS[key]} to answer it. Data mode: ${ctx.dataMode}.`
  );
}

function answerKpi(
  resolved: NonNullable<ReturnType<typeof resolveMetricValue>>,
  range: DateRange,
  ctx: ReturnType<typeof readWorkspaceContext>,
): { answer: string; grounded: GroundedMetric[]; unanswerable: boolean } {
  const grounded: GroundedMetric[] = [
    {
      key: resolved.key,
      value: resolved.value,
      source:
        resolved.sourceLabels.length > 0
          ? resolved.sourceLabels.join(', ')
          : 'no imported source recorded',
    },
  ];
  if (resolved.value === null) {
    return {
      answer: missingDataAnswer(resolved.key, range, ctx),
      grounded,
      unanswerable: true,
    };
  }
  const currentText = formatKpiValue(resolved.value, resolved.unit, resolved.currency);
  const deltaText =
    resolved.deltaPct === null
      ? 'No previous-period comparison is available.'
      : `That is ${formatDelta(resolved.deltaPct)} compared with the previous equal-length period.`;
  const sources =
    resolved.sourceLabels.length > 0
      ? ` Sources: ${resolved.sourceLabels.join(', ')}.`
      : '';
  const diagnosticNote = resolved.isDiagnostic
    ? ' This is a diagnostic value, not a KPI.'
    : '';
  return {
    answer:
      `${resolved.label} was ${currentText} from ${range.start_date} to ` +
      `${range.end_date}. ${deltaText}${sources}${diagnosticNote}`,
    grounded,
    unanswerable: false,
  };
}

function answerComparison(
  resolved: NonNullable<ReturnType<typeof resolveMetricValue>>,
  db: AppDatabase,
  workspaceId: string,
  range: DateRange,
  ctx: ReturnType<typeof readWorkspaceContext>,
): { answer: string; grounded: GroundedMetric[]; unanswerable: boolean } {
  const grounded: GroundedMetric[] = [
    {
      key: resolved.key,
      value: resolved.value,
      source:
        resolved.sourceLabels.length > 0
          ? resolved.sourceLabels.join(', ')
          : 'no imported source recorded',
    },
  ];
  if (resolved.value === null || resolved.previousValue === null) {
    return {
      answer: missingDataAnswer(resolved.key, range, ctx),
      grounded,
      unanswerable: true,
    };
  }
  const scope = requireWorkspaceScope(db, workspaceId);
  const current = aggregateMetrics(db, scope, {
    metricNames: ['spend_cents'],
    startDate: range.start_date,
    endDate: range.end_date,
  });
  const spendAgg = current.get('spend_cents');
  const spendText =
    spendAgg !== undefined && spendAgg.rowCount > 0
      ? formatMoney(spendAgg.sum, ctx.currency)
      : null;
  if (spendText !== null) {
    grounded.push({
      key: 'spend_cents',
      value: spendAgg?.sum ?? null,
      source:
        spendAgg !== undefined && spendAgg.sourceLabels.length > 0
          ? spendAgg.sourceLabels.join(', ')
          : 'no imported source recorded',
    });
  }
  const currentText = formatKpiValue(resolved.value, resolved.unit, resolved.currency);
  const previousText = formatKpiValue(
    resolved.previousValue,
    resolved.unit,
    resolved.currency,
  );
  const deltaText =
    resolved.deltaPct === null
      ? 'The change could not be compared with a previous period.'
      : `a change of ${formatDelta(resolved.deltaPct)}`;
  const spendSentence =
    spendText === null
      ? 'No ad spend was recorded for this period.'
      : `Total ad spend in the same period was ${spendText}.`;
  return {
    answer:
      `${resolved.label} was ${currentText} from ${range.start_date} to ` +
      `${range.end_date}, compared with ${previousText} in the previous ` +
      `equal-length period (${deltaText}). ${spendSentence} The numbers ` +
      `moved together in these periods, but that does not prove one caused the other.`,
    grounded,
    unanswerable: false,
  };
}

function answerRevenueBySource(
  db: AppDatabase,
  workspaceId: string,
  range: DateRange,
  ctx: ReturnType<typeof readWorkspaceContext>,
): { answer: string; grounded: GroundedMetric[]; unanswerable: boolean } {
  const report = getRevenueBySource(db, workspaceId, range);
  if (report.sources.length === 0) {
    return {
      answer: missingDataAnswer('revenue_by_source', range, ctx),
      grounded: [
        {
          key: 'revenue_by_source',
          value: null,
          source: 'no imported source recorded',
        },
      ],
      unanswerable: true,
    };
  }
  const grounded: GroundedMetric[] = report.sources.map((source) => ({
    key: 'revenue_by_source',
    value: source.revenue_cents,
    source: source.source,
  }));
  const lines = report.sources.map(
    (source) =>
      `${source.source}: ${formatMoney(source.revenue_cents, ctx.currency)} ` +
      `from ${source.customers} customer${source.customers === 1 ? '' : 's'}`,
  );
  return {
    answer:
      `Revenue by source from ${range.start_date} to ${range.end_date}: ` +
      `${lines.join('; ')}.`,
    grounded,
    unanswerable: false,
  };
}

function answerSpend(
  db: AppDatabase,
  workspaceId: string,
  range: DateRange,
  ctx: ReturnType<typeof readWorkspaceContext>,
): { answer: string; grounded: GroundedMetric[]; unanswerable: boolean } {
  const scope = requireWorkspaceScope(db, workspaceId);
  const aggregates = aggregateMetrics(db, scope, {
    metricNames: ['spend_cents'],
    startDate: range.start_date,
    endDate: range.end_date,
  });
  const spendAgg = aggregates.get('spend_cents');
  if (spendAgg === undefined || spendAgg.rowCount === 0) {
    return {
      answer:
        `No ad spend was recorded from ${range.start_date} to ` +
        `${range.end_date}. Import an ad spend export to answer this.`,
      grounded: [
        {
          key: 'spend_cents',
          value: null,
          source: 'no imported source recorded',
        },
      ],
      unanswerable: true,
    };
  }
  const pacing = computeSpendPacing(db, workspaceId, range.start_date, range.end_date);
  const pacingSentence =
    pacing === null || pacing.pacing_ratio === null
      ? 'No monthly budget is set, so pacing cannot be computed.'
      : `That is ${formatDelta((pacing.pacing_ratio - 1) * 100)} against the ` +
        `${formatMoney(pacing.budget_cents, ctx.currency)} budget for the period.`;
  return {
    answer:
      `Total ad spend was ${formatMoney(spendAgg.sum, ctx.currency)} from ` +
      `${range.start_date} to ${range.end_date}. ${pacingSentence}`,
    grounded: [
      {
        key: 'spend_cents',
        value: spendAgg.sum,
        source:
          spendAgg.sourceLabels.length > 0
            ? spendAgg.sourceLabels.join(', ')
            : 'no imported source recorded',
      },
    ],
    unanswerable: false,
  };
}

const QA_NARRATION_PROMPT =
  'You are a plain-language marketing analyst. Rewrite the answer below ' +
  'in clear sentences using ONLY the numbers given. Do not invent ' +
  'numbers, benchmarks, or causes. Keep every figure exactly as given.';

/**
 * Answer a plain-language question from workspace data only. The
 * question never reaches the database except through the fixed intent
 * planner above; the model only narrates computed numbers.
 */
export async function answerQuestion(
  db: AppDatabase,
  workspaceId: string,
  question: string,
  dateRange?: DateRange,
  options: QaOptions = {},
): Promise<AiAskResponse> {
  if (question.trim() === '') {
    throw new Error('question must not be empty');
  }
  const ctx = readWorkspaceContext(db, workspaceId);
  getWorkspaceMode(db, workspaceId);
  const actorId = options.actorId ?? 'ai-layer';

  const range =
    dateRange === undefined
      ? defaultDateRange(db, workspaceId)
      : dateRangeSchema.parse(dateRange);
  if (range === null) {
    return aiAskResponseSchema.parse({
      answer:
        'No data has been imported into this workspace yet, so no ' +
        'question can be answered. Import a channel CSV or add manual ' +
        'figures first.',
      unanswerable: true,
      ai_status: 'skipped',
      grounded_metrics: [],
    });
  }

  const intent = planQuestion(question);
  let outcome: {
    answer: string;
    grounded: GroundedMetric[];
    unanswerable: boolean;
  };
  if (intent.kind === 'kpi' || intent.kind === 'comparison') {
    const key = kpiKeySchema.parse(intent.kpiKey);
    const resolved = resolveMetricValue(db, workspaceId, key, range);
    if (resolved === null) {
      outcome = {
        answer: missingDataAnswer(key, range, ctx),
        grounded: [
          { key, value: null, source: 'no imported source recorded' },
        ],
        unanswerable: true,
      };
    } else if (intent.kind === 'comparison') {
      outcome = answerComparison(resolved, db, workspaceId, range, ctx);
    } else {
      outcome = answerKpi(resolved, range, ctx);
    }
  } else if (intent.kind === 'revenue-by-source') {
    outcome = answerRevenueBySource(db, workspaceId, range, ctx);
  } else if (intent.kind === 'spend') {
    outcome = answerSpend(db, workspaceId, range, ctx);
  } else {
    outcome = {
      answer:
        `I can only answer questions about workspace numbers: ${ANSWERABLE_TOPICS}. ` +
        `Your question did not match any of those.`,
      grounded: [],
      unanswerable: true,
    };
  }

  const groundedMetrics = outcome.grounded.map((metric) => ({
    key: metric.key,
    value: metric.value,
    source: metric.source,
  }));

  // Deterministic answers need no AI call. AI narration is optional
  // polish, gated by consent (R23), and only for answerable questions.
  if (outcome.unanswerable || !ctx.aiDataConsent) {
    if (!outcome.unanswerable && !ctx.aiDataConsent) {
      logActivity(db, {
        workspaceId: ctx.workspaceId,
        actorType: 'user',
        actorId,
        action: 'ai.ask',
        status: 'blocked_policy',
        summary: 'AI narration skipped: workspace ai_data_consent is off.',
        metadata: { ai_status: 'skipped' },
      });
    }
    return aiAskResponseSchema.parse({
      answer: outcome.answer,
      unanswerable: outcome.unanswerable,
      ai_status: 'skipped',
      grounded_metrics: groundedMetrics,
    });
  }

  const client = options.gemini ?? getDefaultGeminiClient();
  const payload = stripPiiDeep({
    question,
    date_range: range,
    answer: outcome.answer,
    grounded_metrics: groundedMetrics,
  });
  const prompt = `${QA_NARRATION_PROMPT}\n\n${JSON.stringify(payload)}`;
  const result = await client.generateText(prompt);
  if (result.status === 'generated' && result.text !== null) {
    logActivity(db, {
      workspaceId: ctx.workspaceId,
      actorType: 'user',
      actorId,
      action: 'ai.ask',
      status: 'success',
      summary: 'AI narration generated for a grounded answer.',
      metadata: { ai_status: 'generated' },
    });
    return aiAskResponseSchema.parse({
      answer: stripPii(result.text).text,
      unanswerable: false,
      ai_status: aiStatusSchema.parse('generated'),
      grounded_metrics: groundedMetrics,
    });
  }
  logActivity(db, {
    workspaceId: ctx.workspaceId,
    actorType: 'user',
    actorId,
    action: 'ai.ask',
    status: 'skipped_quota',
    summary: `AI narration fell back to the deterministic answer (reason: ${result.fallbackReason ?? 'unknown'}).`,
    metadata: { ai_status: 'fallback_no_quota' },
  });
  return aiAskResponseSchema.parse({
    answer: outcome.answer,
    unanswerable: false,
    ai_status: aiStatusSchema.parse('fallback_no_quota'),
    grounded_metrics: groundedMetrics,
  });
}
