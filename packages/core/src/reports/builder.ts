/**
 * Report snapshot builder (plan sections 3–4, P6).
 *
 * A report is an IMMUTABLE snapshot: the JSON stored in reports.snapshot_json
 * is the exact numbers the owner saw, frozen at generation time. A corrected
 * report is a new report row, never an edit of an old snapshot. The only
 * field ever updated afterwards is reports.pdf_path, which is a pointer to
 * the rendered file, not part of the snapshot (see pdf-renderer.ts).
 *
 * The builder never generates AI text itself (P5 owns the AI layer and is
 * deliberately not imported here). Callers pass an already-generated
 * summary via options.aiSummary; when includeAi is true but no summary is
 * supplied, ai_status is honestly 'fallback_no_quota' (R21) and
 * ai_summary stays null — the figures are complete without it.
 *
 * Snapshots use the frozen snake_case wire format throughout, so the same
 * JSON can be served by the REST API (P7) and the MCP generate_report tool
 * (P10) without re-mapping. Every component is Zod-validated by the frozen
 * P1/P3 schemas before the snapshot itself is validated and stored.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import {
  requireWorkspaceScope,
  WorkspaceNotFoundError,
} from '../db/demo-guard';
import { reports, workspaces } from '../db/schema';
import {
  getChannelReport,
  getEcommerceOverlay,
} from '../kpi/channels';
import {
  getDailySpendAndLeads,
  getOverviewKpis,
  getRevenueBySource,
} from '../kpi/engine';
import { computeSpendPacing } from '../kpi/pacing';
import { aiStatusSchema, type AiStatus } from '../schemas/api';
import {
  channelReportSchema,
  kpiOverviewResponseSchema,
  kpiValueSchema,
  revenueBySourceSchema,
  spendPacingSchema,
} from '../schemas/kpi';
import {
  currencySchema,
  dateRangeSchema,
  idSchema,
  isoDateSchema,
  isoDateTimeSchema,
  type Channel,
  type DataMode,
} from '../schemas/shared';

/** The report id does not identify a stored report. */
export class ReportNotFoundError extends Error {
  readonly reportId: string;

  constructor(reportId: string) {
    super(`report not found: ${reportId}`);
    this.name = 'ReportNotFoundError';
    this.reportId = reportId;
  }
}

/** A stored snapshot_json that cannot be parsed or validated. */
export class InvalidReportSnapshotError extends Error {
  readonly reportId: string;

  constructor(reportId: string, reason: string) {
    super(`stored snapshot for report ${reportId} is invalid: ${reason}`);
    this.name = 'InvalidReportSnapshotError';
    this.reportId = reportId;
  }
}

/**
 * One day of the spend/leads trend series inside a snapshot. Wire format:
 * snake_case, matching the stored JSON the API and MCP tools serve.
 */
export const reportDailyRowSchema = z.object({
  date: isoDateSchema,
  spend_cents: z.number().int().nonnegative(),
  leads: z.number().int().nonnegative(),
  cpl_cents: z.number().finite().nullable(),
  has_data: z.boolean(),
});
export type ReportDailyRow = z.infer<typeof reportDailyRowSchema>;

/**
 * The immutable report snapshot. Brand colours are plain nullable strings
 * on purpose: an invalid stored hex must never fail snapshot validation —
 * the renderers fall back to default colours instead (see format.ts).
 */
export const reportSnapshotSchema = z.object({
  report_id: idSchema,
  workspace: z.object({
    id: idSchema,
    name: z.string().min(1),
    slug: z.string().min(1),
    currency: currencySchema,
    timezone: z.string().min(1),
    brand_logo_url: z.string().nullable(),
    brand_primary_hex: z.string().nullable(),
    brand_accent_hex: z.string().nullable(),
  }),
  data_mode: z.enum(['demo', 'real']),
  period_start: isoDateSchema,
  period_end: isoDateSchema,
  overview: kpiOverviewResponseSchema,
  channels: z.object({
    ga4: channelReportSchema,
    google_ads: channelReportSchema,
    meta_ads: channelReportSchema,
    social: channelReportSchema,
    email: channelReportSchema,
    seo: channelReportSchema,
    crm_revenue: channelReportSchema,
  }),
  pacing: spendPacingSchema.nullable(),
  revenue_by_source: revenueBySourceSchema,
  ecommerce_kpis: z.array(kpiValueSchema),
  daily: z.array(reportDailyRowSchema),
  ai_summary: z.string().nullable(),
  ai_status: aiStatusSchema,
  title: z.string().min(1),
  generated_at: isoDateTimeSchema,
  generated_by: z.enum(['user', 'autonomous_worker']),
});
export type ReportSnapshot = z.infer<typeof reportSnapshotSchema>;

/** Channels included in every snapshot, in display order. */
const ALL_REPORT_CHANNELS: readonly Channel[] = [
  'ga4',
  'google_ads',
  'meta_ads',
  'social',
  'email',
  'seo',
  'crm_revenue',
];

/** Who created the report row (plan section 3: user | autonomous_worker). */
export type ReportCreator = 'user' | 'autonomous_worker';

export interface GenerateReportSnapshotOptions {
  /** Caller-supplied AI summary text (P5). Never generated here. */
  aiSummary?: string | null;
  createdBy?: ReportCreator;
  title?: string;
  /** Actor recorded in the activity log (R17). Defaults to 'system'. */
  actorId?: string;
}

export interface GeneratedReport {
  id: string;
  workspaceId: string;
  title: string;
  periodStart: string;
  periodEnd: string;
  aiSummary: string | null;
  aiStatus: AiStatus;
  createdBy: ReportCreator;
  createdAt: string;
  snapshot: ReportSnapshot;
}

/**
 * Fetch one reports row by id. Returns null when missing (no throw) so
 * web layers can map it to a 404; use readReportRow when a missing row
 * is an error.
 */
export function getReportRow(db: AppDatabase, reportId: string) {
  return (
    db.select().from(reports).where(eq(reports.id, reportId)).get() ?? null
  );
}

/**
 * Parse stored snapshot JSON, throwing InvalidReportSnapshotError on
 * null, malformed, or schema-invalid content. A corrupt snapshot must
 * never render as if it were real numbers (R19).
 */
export function parseReportSnapshot(
  snapshotJson: string | null,
  reportId: string,
): ReportSnapshot {
  if (snapshotJson === null) {
    throw new InvalidReportSnapshotError(reportId, 'snapshot_json is null');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshotJson) as unknown;
  } catch {
    throw new InvalidReportSnapshotError(
      reportId,
      'snapshot_json is not valid JSON',
    );
  }
  const result = reportSnapshotSchema.safeParse(parsed);
  if (!result.success) {
    throw new InvalidReportSnapshotError(
      reportId,
      result.error.issues.map((issue) => issue.message).join('; '),
    );
  }
  return result.data;
}

/**
 * Fetch a report row and its validated snapshot. Throws
 * ReportNotFoundError when the row is missing.
 */
export function readReportRow(
  db: AppDatabase,
  reportId: string,
): {
  row: NonNullable<ReturnType<typeof getReportRow>>;
  snapshot: ReportSnapshot;
} {
  const row = getReportRow(db, reportId);
  if (row === null) {
    throw new ReportNotFoundError(reportId);
  }
  return { row, snapshot: parseReportSnapshot(row.snapshotJson, reportId) };
}

/**
 * Build and store an immutable report snapshot for a workspace and
 * period. All queries are scoped by workspace_id AND is_demo (R6) via
 * the P3 engines, and the stored snapshot is tagged with data_mode so
 * demo reports can never be mistaken for real ones (R25).
 *
 * Throws WorkspaceNotFoundError for an unknown workspace and ZodError
 * for an invalid or inverted period. The ai_status derivation is
 * honest by construction: 'generated' only when caller-supplied summary
 * text is stored, 'fallback_no_quota' when an AI summary was requested
 * but none was supplied, 'skipped' otherwise (R21).
 */
export function generateReportSnapshot(
  db: AppDatabase,
  workspaceId: string,
  periodStart: string,
  periodEnd: string,
  includeAi: boolean,
  options: GenerateReportSnapshotOptions = {},
): GeneratedReport {
  const range = dateRangeSchema.parse({
    start_date: periodStart,
    end_date: periodEnd,
  });
  const scope = requireWorkspaceScope(db, workspaceId);
  const workspace = db
    .select({
      name: workspaces.name,
      slug: workspaces.slug,
      currency: workspaces.currency,
      timezone: workspaces.timezone,
      brandLogoUrl: workspaces.brandLogoUrl,
      brandPrimaryHex: workspaces.brandPrimaryHex,
      brandAccentHex: workspaces.brandAccentHex,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (workspace === undefined) {
    // requireWorkspaceScope already throws for a missing workspace; this
    // is unreachable, kept so the row type stays total under strict mode.
    throw new WorkspaceNotFoundError(workspaceId);
  }

  const dateRange = {
    start_date: range.start_date,
    end_date: range.end_date,
  };
  const overview = getOverviewKpis(db, workspaceId, dateRange);
  const channels = {
    ga4: getChannelReport(db, workspaceId, 'ga4', dateRange),
    google_ads: getChannelReport(db, workspaceId, 'google_ads', dateRange),
    meta_ads: getChannelReport(db, workspaceId, 'meta_ads', dateRange),
    social: getChannelReport(db, workspaceId, 'social', dateRange),
    email: getChannelReport(db, workspaceId, 'email', dateRange),
    seo: getChannelReport(db, workspaceId, 'seo', dateRange),
    crm_revenue: getChannelReport(db, workspaceId, 'crm_revenue', dateRange),
  };
  // Keep the channel list data-driven so a future channel cannot be
  // silently dropped from the snapshot: the object above must cover
  // every entry of ALL_REPORT_CHANNELS.
  for (const channel of ALL_REPORT_CHANNELS) {
    if (channels[channel] === undefined) {
      throw new Error(`channel report missing from snapshot: ${channel}`);
    }
  }
  const pacing = computeSpendPacing(db, workspaceId, range.start_date, range.end_date);
  const revenueBySource = getRevenueBySource(db, workspaceId, dateRange);
  const ecommerce = getEcommerceOverlay(db, workspaceId, dateRange);
  const dailySeries = getDailySpendAndLeads(db, workspaceId, dateRange);

  const aiSummary =
    options.aiSummary === undefined || options.aiSummary === ''
      ? null
      : options.aiSummary;
  const aiStatus: AiStatus =
    aiSummary !== null
      ? 'generated'
      : includeAi
        ? 'fallback_no_quota'
        : 'skipped';

  const createdBy: ReportCreator = options.createdBy ?? 'user';
  const title =
    options.title ??
    `${workspace.name} marketing report (${range.start_date} to ${range.end_date})`;
  const reportId = randomUUID();
  const generatedAt = new Date().toISOString();
  const dataMode: DataMode = scope.dataMode;

  const snapshot = reportSnapshotSchema.parse({
    report_id: reportId,
    workspace: {
      id: workspaceId,
      name: workspace.name,
      slug: workspace.slug,
      currency: workspace.currency,
      timezone: workspace.timezone,
      brand_logo_url: workspace.brandLogoUrl,
      brand_primary_hex: workspace.brandPrimaryHex,
      brand_accent_hex: workspace.brandAccentHex,
    },
    data_mode: dataMode,
    period_start: range.start_date,
    period_end: range.end_date,
    overview,
    channels,
    pacing,
    revenue_by_source: revenueBySource,
    ecommerce_kpis: ecommerce.kpis,
    daily: dailySeries.map((day) => ({
      date: day.date,
      spend_cents: day.spendCents,
      leads: day.leads,
      cpl_cents: day.cplCents,
      has_data: day.hasData,
    })),
    ai_summary: aiSummary,
    ai_status: aiStatus,
    title,
    generated_at: generatedAt,
    generated_by: createdBy,
  });

  db.insert(reports)
    .values({
      id: reportId,
      workspaceId,
      title,
      periodStart: range.start_date,
      periodEnd: range.end_date,
      snapshotJson: JSON.stringify(snapshot),
      aiSummary,
      createdBy,
    })
    .run();

  logActivity(db, {
    workspaceId,
    actorType: createdBy === 'autonomous_worker' ? 'autonomous_worker' : 'user',
    actorId: options.actorId ?? 'system',
    action: 'report.generated',
    status: 'success',
    summary: `Report "${title}" generated for ${range.start_date} to ${range.end_date}`,
    metadata: { report_id: reportId, data_mode: dataMode, ai_status: aiStatus },
  });

  const stored = getReportRow(db, reportId);
  if (stored === null) {
    throw new Error(`report row missing immediately after insert: ${reportId}`);
  }
  return {
    id: reportId,
    workspaceId,
    title,
    periodStart: range.start_date,
    periodEnd: range.end_date,
    aiSummary,
    aiStatus,
    createdBy,
    createdAt: stored.createdAt,
    snapshot,
  };
}
