/**
 * Recommendation engine (plan section 4, rules R13–R19).
 *
 * Drafts ranked recommendations grounded strictly in workspace
 * metrics — deterministic rules first, with an optional AI ranking
 * pass that may only reorder the drafts, never invent new ones.
 * Every draft is saved with status "draft" and
 * requires_owner_approval: true. NOTHING here spends money, edits
 * campaigns, or messages clients (R14–R16): approval happens only
 * through recordDecision, and even an approved draft is a human's
 * decision to act on, not an executed action.
 *
 * Impact scores are deterministic: score = min(0.95, 0.3 + magnitude),
 * where magnitude is the relative change (or overspend ratio) that
 * triggered the rule. No industry benchmarks are used (R19).
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import { getWorkspaceMode, requireWorkspaceScope } from '../db/demo-guard';
import { recommendations } from '../db/schema';
import { logActivity } from '../activity/logger';
import type { Anomaly } from '../schemas/alerts';
import {
  recommendationDecisionSchema,
  recommendationSchema,
  type Recommendation,
  type RecommendationActionType,
} from '../schemas/alerts';
import {
  aiStatusSchema,
  type AiStatus,
} from '../schemas/api';
import {
  dateRangeSchema,
  type Channel,
  type DateRange,
} from '../schemas/shared';
import { getChannelReport } from '../kpi/channels';
import {
  aggregateMetrics,
  getOverviewKpis,
} from '../kpi/engine';
import { computeSpendPacing } from '../kpi/pacing';
import {
  formatDelta,
  formatKpiValue,
  formatMoney,
  readWorkspaceContext,
} from './context';
import { getDefaultGeminiClient, type GeminiClient } from './gemini-client';
import { stripPiiDeep } from './privacy-filter';

export interface DraftedRecommendation extends Recommendation {
  requires_owner_approval: true;
}

export interface DraftRecommendationsResult {
  workspace_id: string;
  data_mode: 'demo' | 'real';
  recommendations: DraftedRecommendation[];
  ai_status: AiStatus;
}

export interface RecommenderOptions {
  /** Injected client (tests) — defaults to the environment client. */
  gemini?: GeminiClient;
  /** Deterministic anomalies supplied by the caller (P4 shapes). */
  anomalies?: Anomaly[];
  /** Actor recorded in the activity log; defaults to "ai-layer". */
  actorId?: string;
}

/** A candidate draft before persistence. */
interface RecommendationCandidate {
  title: string;
  rationale: string;
  actionType: RecommendationActionType;
  expectedImpactScore: number;
  evidence: Record<string, unknown>;
}

/** Clamp a rule magnitude into the documented 0.1–0.95 score band. */
function impactScore(magnitude: number): number {
  return Math.min(0.95, Math.max(0.1, 0.3 + magnitude));
}

const MAX_DRAFTS_PER_RUN = 5;

function toRecommendation(row: typeof recommendations.$inferSelect): Recommendation {
  return recommendationSchema.parse({
    id: row.id,
    workspace_id: row.workspaceId,
    title: row.title ?? '',
    rationale: row.rationale ?? '',
    action_type: row.actionType,
    expected_impact_score: row.expectedImpactScore ?? 0,
    evidence_json: row.evidenceJson ?? '{}',
    status: row.status,
    decided_by: row.decidedBy,
    decided_at: row.decidedAt,
  });
}

function toDrafted(row: typeof recommendations.$inferSelect): DraftedRecommendation {
  return { ...toRecommendation(row), requires_owner_approval: true };
}

export class RecommendationNotFoundError extends Error {
  readonly recommendationId: string;

  constructor(recommendationId: string) {
    super(`recommendation not found: ${recommendationId}`);
    this.name = 'RecommendationNotFoundError';
    this.recommendationId = recommendationId;
  }
}

export class RecommendationAlreadyDecidedError extends Error {
  readonly recommendationId: string;
  readonly status: string;

  constructor(recommendationId: string, status: string) {
    super(`recommendation ${recommendationId} is already ${status}`);
    this.name = 'RecommendationAlreadyDecidedError';
    this.recommendationId = recommendationId;
    this.status = status;
  }
}

interface RuleInputs {
  overview: ReturnType<typeof getOverviewKpis>;
  channelReports: Map<Channel, ReturnType<typeof getChannelReport>>;
  pacingRatio: number | null;
  spendByChannel: Map<string, number>;
  anomalies: Anomaly[];
  currency: string;
  range: DateRange;
}

function kpiOf(
  overview: ReturnType<typeof getOverviewKpis>,
  key: string,
): (typeof overview.kpis)[number] | undefined {
  return overview.kpis.find((kpi) => kpi.key === key);
}

function buildCandidates(inputs: RuleInputs): RecommendationCandidate[] {
  const candidates: RecommendationCandidate[] = [];
  const { range, currency } = inputs;
  const rangeText = `${range.start_date} to ${range.end_date}`;

  const cpl = kpiOf(inputs.overview, 'cpl');
  if (
    cpl?.value !== null &&
    cpl?.value !== undefined &&
    cpl.delta_pct !== null &&
    cpl.delta_pct > 20
  ) {
    candidates.push({
      title: `Cost per lead rose ${formatDelta(cpl.delta_pct)} — review the highest-spend campaigns`,
      rationale:
        `Cost per lead was ${formatKpiValue(cpl.value, 'currency_cents', currency)} ` +
        `from ${rangeText}, up ${formatDelta(cpl.delta_pct)} on the previous period. ` +
        `Check the highest-spend campaigns first: pause nothing without checking ` +
        `landing pages and follow-up, and change budgets only with explicit approval.`,
      actionType: 'advisory_only',
      expectedImpactScore: impactScore(Math.abs(cpl.delta_pct) / 100),
      evidence: {
        rule: 'cpl_surge',
        kpi_key: 'cpl',
        value: cpl.value,
        delta_pct: cpl.delta_pct,
        date_range: range,
      },
    });
  }

  const leads = kpiOf(inputs.overview, 'leads');
  if (
    leads?.value !== null &&
    leads?.value !== undefined &&
    leads.delta_pct !== null &&
    leads.delta_pct < -20
  ) {
    candidates.push({
      title: `Leads fell ${formatDelta(leads.delta_pct)} — audit follow-up and landing pages`,
      rationale:
        `Leads were ${formatKpiValue(leads.value, 'count')} from ${rangeText}, ` +
        `down ${formatDelta(leads.delta_pct)} on the previous period. Before ` +
        `changing spend, check that enquiry follow-up and landing pages still ` +
        `work: a broken form looks exactly like falling demand.`,
      actionType: 'advisory_only',
      expectedImpactScore: impactScore(Math.abs(leads.delta_pct) / 100),
      evidence: {
        rule: 'leads_fell',
        kpi_key: 'leads',
        value: leads.value,
        delta_pct: leads.delta_pct,
        date_range: range,
      },
    });
  }

  if (inputs.pacingRatio !== null && inputs.pacingRatio > 1) {
    candidates.push({
      title: 'Spend is ahead of budget — review pacing before adding budget',
      rationale:
        `Spend for ${rangeText} is ${(inputs.pacingRatio * 100).toFixed(0)}% of the ` +
        `budget for the period. Do not add budget automatically: review which ` +
        `campaigns drove the spend and decide explicitly.`,
      actionType: 'budget_shift',
      expectedImpactScore: impactScore((inputs.pacingRatio - 1) * 2),
      evidence: {
        rule: 'overspend',
        pacing_ratio: inputs.pacingRatio,
        date_range: range,
      },
    });
  }

  const roas = kpiOf(inputs.overview, 'roas');
  if (
    roas?.value !== null &&
    roas?.value !== undefined &&
    roas.value < 1
  ) {
    candidates.push({
      title: 'Return on ad spend is below 1.00 — review the weakest campaigns',
      rationale:
        `Return on ad spend was ${formatKpiValue(roas.value, 'ratio')} from ` +
        `${rangeText}: less revenue than ad spend in the period. Review the ` +
        `weakest campaigns and the revenue import before changing anything.`,
      actionType: 'advisory_only',
      expectedImpactScore: impactScore(1 - roas.value),
      evidence: {
        rule: 'roas_below_one',
        kpi_key: 'roas',
        value: roas.value,
        date_range: range,
      },
    });
  }

  // Spend with no recorded results: check tracking before spending more.
  const spendNoResult: ReadonlyArray<{
    channel: Channel;
    label: string;
    resultKey: string;
    resultLabel: string;
  }> = [
    { channel: 'meta_ads', label: 'Meta Ads', resultKey: 'meta_results', resultLabel: 'results' },
    { channel: 'google_ads', label: 'Google Ads', resultKey: 'google_ads_conversions', resultLabel: 'conversions' },
    { channel: 'social', label: 'Social / LinkedIn', resultKey: 'linkedin_cost_per_qualified_lead', resultLabel: 'qualified leads' },
  ];
  for (const entry of spendNoResult) {
    const spend = inputs.spendByChannel.get(entry.channel) ?? 0;
    const report = inputs.channelReports.get(entry.channel);
    const resultKpi = report?.kpis.find((kpi) => kpi.key === entry.resultKey);
    const hasResults =
      resultKpi !== undefined &&
      resultKpi.value !== null &&
      (entry.channel === 'social' ? true : resultKpi.value > 0);
    if (spend > 0 && !hasResults) {
      candidates.push({
        title: `${entry.label} spent ${formatMoney(spend, currency)} with no recorded ${entry.resultLabel} — check tracking`,
        rationale:
          `${entry.label} recorded ${formatMoney(spend, currency)} of spend from ` +
          `${rangeText} with no ${entry.resultLabel} in the imported data. ` +
          `Check that conversion tracking and the import both cover this channel ` +
          `before spending more.`,
        actionType: 'advisory_only',
        expectedImpactScore: impactScore(0.4),
        evidence: {
          rule: 'spend_no_results',
          channel: entry.channel,
          spend_cents: spend,
          date_range: range,
        },
      });
    }
  }

  const emailReport = inputs.channelReports.get('email');
  const unsubscribes = emailReport?.kpis.find(
    (kpi) => kpi.key === 'email_unsubscribes',
  );
  if (
    unsubscribes?.value !== null &&
    unsubscribes?.value !== undefined &&
    unsubscribes.value > 0 &&
    unsubscribes.delta_pct !== null &&
    unsubscribes.delta_pct > 0
  ) {
    candidates.push({
      title: `Unsubscribes rose ${formatDelta(unsubscribes.delta_pct)} — review email frequency and content`,
      rationale:
        `Unsubscribes were ${formatKpiValue(unsubscribes.value, 'count')} from ` +
        `${rangeText}, up ${formatDelta(unsubscribes.delta_pct)} on the previous ` +
        `period. Review send frequency and whether recent content matches what ` +
        `subscribers signed up for.`,
      actionType: 'advisory_only',
      expectedImpactScore: impactScore(Math.abs(unsubscribes.delta_pct) / 100),
      evidence: {
        rule: 'unsubscribes_rising',
        kpi_key: 'email_unsubscribes',
        value: unsubscribes.value,
        delta_pct: unsubscribes.delta_pct,
        date_range: range,
      },
    });
  }

  for (const anomaly of inputs.anomalies) {
    if (anomaly.severity !== 'critical' && anomaly.severity !== 'warning') {
      continue;
    }
    candidates.push({
      title: `Anomaly on ${anomaly.date}: ${anomaly.kpi_key} spiked — investigate before acting`,
      rationale:
        `${anomaly.plain_explanation} Observed ${anomaly.observed_value} against a ` +
        `28-day baseline median of ${anomaly.baseline_median} (z-score ` +
        `${anomaly.z_score.toFixed(1)}). Investigate what changed on that day ` +
        `before changing budgets or campaigns.`,
      actionType: 'advisory_only',
      expectedImpactScore: impactScore(Math.min(0.6, Math.abs(anomaly.z_score) / 10)),
      evidence: {
        rule: 'anomaly_spike',
        channel: anomaly.channel,
        kpi_key: anomaly.kpi_key,
        severity: anomaly.severity,
        observed_value: anomaly.observed_value,
        baseline_median: anomaly.baseline_median,
        z_score: anomaly.z_score,
        date: anomaly.date,
      },
    });
  }

  candidates.sort(
    (a, b) =>
      b.expectedImpactScore - a.expectedImpactScore ||
      a.title.localeCompare(b.title),
  );
  return candidates.slice(0, MAX_DRAFTS_PER_RUN);
}

/**
 * Ask the model ONLY to reorder draft titles by priority. The response
 * must be a JSON array containing exactly the candidate titles; anything
 * else is ignored and the deterministic order stands.
 */
function applyAiRanking(
  candidates: RecommendationCandidate[],
  responseText: string,
): RecommendationCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseText) as unknown;
  } catch {
    return candidates;
  }
  if (!Array.isArray(parsed)) {
    return candidates;
  }
  const titles = parsed.filter(
    (item): item is string => typeof item === 'string',
  );
  const candidateTitles = new Set(candidates.map((item) => item.title));
  if (
    titles.length !== candidates.length ||
    new Set(titles).size !== titles.length ||
    titles.some((title) => !candidateTitles.has(title))
  ) {
    return candidates;
  }
  const byTitle = new Map(candidates.map((item) => [item.title, item]));
  const ranked: RecommendationCandidate[] = [];
  for (const title of titles) {
    const candidate = byTitle.get(title);
    if (candidate !== undefined) {
      ranked.push(candidate);
    }
  }
  return ranked;
}

/**
 * Draft recommendations for a workspace and persist them as drafts.
 * Deterministic rules always run; AI ranking is optional and gated by
 * consent (R23). Existing open drafts with the same title are reused,
 * never duplicated.
 */
export async function draftRecommendations(
  db: AppDatabase,
  workspaceId: string,
  dateRange: DateRange,
  options: RecommenderOptions = {},
): Promise<DraftRecommendationsResult> {
  const range = dateRangeSchema.parse(dateRange);
  const ctx = readWorkspaceContext(db, workspaceId);
  getWorkspaceMode(db, workspaceId);
  const actorId = options.actorId ?? 'ai-layer';
  const anomalies = options.anomalies ?? [];

  const overview = getOverviewKpis(db, workspaceId, range);
  const channelReports = new Map<Channel, ReturnType<typeof getChannelReport>>();
  const channels: readonly Channel[] = [
    'ga4',
    'google_ads',
    'meta_ads',
    'social',
    'email',
    'seo',
    'crm_revenue',
  ];
  for (const channel of channels) {
    channelReports.set(channel, getChannelReport(db, workspaceId, channel, range));
  }
  const scope = requireWorkspaceScope(db, workspaceId);
  // Spend attributed per channel, so spend-without-results rules fire
  // for the channel that actually spent.
  const spendByChannel = new Map<string, number>();
  for (const channel of ['meta_ads', 'google_ads', 'social'] as const) {
    const perChannel = aggregateMetrics(db, scope, {
      metricNames: ['spend_cents'],
      channels: [channel],
      startDate: range.start_date,
      endDate: range.end_date,
    });
    const agg = perChannel.get('spend_cents');
    if (agg !== undefined && agg.rowCount > 0) {
      spendByChannel.set(channel, agg.sum);
    }
  }
  const pacing = computeSpendPacing(db, workspaceId, range.start_date, range.end_date);

  let candidates = buildCandidates({
    overview,
    channelReports,
    pacingRatio: pacing === null ? null : pacing.pacing_ratio,
    spendByChannel,
    anomalies,
    currency: ctx.currency,
    range,
  });

  let aiStatus: AiStatus = 'skipped';
  if (candidates.length > 0 && ctx.aiDataConsent) {
    const client = options.gemini ?? getDefaultGeminiClient();
    const payload = stripPiiDeep({
      candidates: candidates.map((candidate) => ({
        title: candidate.title,
        rationale: candidate.rationale,
        expected_impact_score: candidate.expectedImpactScore,
        evidence: candidate.evidence,
      })),
    });
    const prompt =
      'Rank these draft recommendations by priority. Reply with ONLY a ' +
      'JSON array of the exact titles, in priority order, nothing else. ' +
      'Do not add, remove, or reword any recommendation.\n\n' +
      JSON.stringify(payload);
    const result = await client.generateText(prompt);
    if (result.status === 'generated' && result.text !== null) {
      candidates = applyAiRanking(candidates, result.text);
      aiStatus = aiStatusSchema.parse('generated');
    } else {
      aiStatus = aiStatusSchema.parse('fallback_no_quota');
    }
  }

  const drafted: DraftedRecommendation[] = [];
  let created = 0;
  let reused = 0;
  for (const candidate of candidates) {
    const existing = db
      .select()
      .from(recommendations)
      .where(
        and(
          eq(recommendations.workspaceId, workspaceId),
          eq(recommendations.title, candidate.title),
          eq(recommendations.status, 'draft'),
        ),
      )
      .get();
    if (existing !== undefined) {
      reused += 1;
      drafted.push(toDrafted(existing));
      continue;
    }
    const id = randomUUID();
    db.insert(recommendations)
      .values({
        id,
        workspaceId,
        title: candidate.title,
        rationale: candidate.rationale,
        actionType: candidate.actionType,
        expectedImpactScore: candidate.expectedImpactScore,
        evidenceJson: JSON.stringify(candidate.evidence),
        status: 'draft',
        decidedBy: null,
        decidedAt: null,
      })
      .run();
    created += 1;
    const row = db
      .select()
      .from(recommendations)
      .where(eq(recommendations.id, id))
      .get();
    if (row !== undefined) {
      drafted.push(toDrafted(row));
    }
  }

  logActivity(db, {
    workspaceId: ctx.workspaceId,
    actorType: 'user',
    actorId,
    action: 'recommendation.drafted',
    status: aiStatus === 'fallback_no_quota' ? 'skipped_quota' : 'success',
    summary: `${drafted.length} recommendation draft(s) ready (${created} new, ${reused} already open). All require owner approval.`,
    metadata: { ai_status: aiStatus, created, reused },
  });

  return {
    workspace_id: workspaceId,
    data_mode: ctx.dataMode,
    recommendations: drafted,
    ai_status: aiStatus,
  };
}

/**
 * Record the owner's decision on a draft. Only drafts can be decided;
 * deciding an already-decided row throws. The decision is logged
 * (R17). Approval does NOT execute anything (R14–R16).
 */
export function recordDecision(
  db: AppDatabase,
  recommendationId: string,
  decision: 'approved' | 'rejected',
  ownerId: string,
  note?: string,
): Recommendation {
  const parsed = recommendationDecisionSchema.parse({ decision, note });
  const row = db
    .select()
    .from(recommendations)
    .where(eq(recommendations.id, recommendationId))
    .get();
  if (row === undefined) {
    throw new RecommendationNotFoundError(recommendationId);
  }
  if (row.status !== 'draft') {
    throw new RecommendationAlreadyDecidedError(
      recommendationId,
      row.status ?? 'unknown',
    );
  }
  const decidedAt = new Date().toISOString();
  db.update(recommendations)
    .set({
      status: parsed.decision,
      decidedBy: ownerId,
      decidedAt,
    })
    .where(eq(recommendations.id, recommendationId))
    .run();
  const updated = db
    .select()
    .from(recommendations)
    .where(eq(recommendations.id, recommendationId))
    .get();
  if (updated === undefined) {
    throw new RecommendationNotFoundError(recommendationId);
  }
  const recommendation = toRecommendation(updated);
  logActivity(db, {
    workspaceId: updated.workspaceId,
    actorType: 'user',
    actorId: ownerId,
    action: 'recommendation.decided',
    status: 'success',
    summary: `Recommendation "${recommendation.title}" ${parsed.decision} by ${ownerId}.`,
    metadata: {
      recommendation_id: recommendationId,
      decision: parsed.decision,
      ...(note !== undefined ? { note } : {}),
    },
  });
  return recommendation;
}
