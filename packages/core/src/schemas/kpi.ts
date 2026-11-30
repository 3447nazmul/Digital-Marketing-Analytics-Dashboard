/**
 * KPI output + audit provenance contracts (plan sections 4–5, rules R1,
 * R7–R11). Values are nullable: a KPI with no usable inputs returns null,
 * never 0 or Infinity (R11).
 */
import { z } from 'zod';
import {
  channelSchema,
  currencySchema,
  dataModeSchema,
  dateRangeSchema,
  idSchema,
  kpiKeySchema,
  metricClassSchema,
  metricUnitSchema,
} from './shared';

/** One computed KPI value with full provenance (R10). */
export const kpiValueSchema = z.object({
  key: kpiKeySchema,
  label: z.string().min(1),
  value: z.number().finite().nullable(),
  unit: metricUnitSchema,
  currency: currencySchema.optional(),
  delta_pct: z.number().finite().nullable(),
  metric_class: metricClassSchema,
  source_labels: z.array(z.string()),
  batch_ids: z.array(z.string()),
});
export type KpiValue = z.infer<typeof kpiValueSchema>;

/** One diagnostic (non-KPI) value shown under a channel's KPIs. */
export const diagnosticValueSchema = z.object({
  key: kpiKeySchema,
  label: z.string().min(1),
  value: z.number().finite().nullable(),
  unit: metricUnitSchema,
  metric_class: metricClassSchema,
});
export type DiagnosticValue = z.infer<typeof diagnosticValueSchema>;

/**
 * Owner Overview response (GET /api/v1/kpis, MCP get_kpis).
 * R1: 5–8 KPI cards, never more.
 */
export const kpiOverviewResponseSchema = z.object({
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  date_range: dateRangeSchema,
  kpis: z.array(kpiValueSchema).min(5).max(8),
});
export type KpiOverviewResponse = z.infer<typeof kpiOverviewResponseSchema>;

/** Per-channel report (GET /api/v1/channels/:channel). */
export const channelReportSchema = z.object({
  channel: channelSchema,
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  date_range: dateRangeSchema,
  kpis: z.array(kpiValueSchema),
  diagnostics: z.array(diagnosticValueSchema),
});
export type ChannelReport = z.infer<typeof channelReportSchema>;

/** Spend pacing against the workspace monthly budget. */
export const spendPacingSchema = z.object({
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  budget_cents: z.number().int().nonnegative(),
  spent_cents: z.number().int().nonnegative(),
  remaining_cents: z.number().int(),
  pacing_ratio: z.number().finite().nullable(),
});
export type SpendPacing = z.infer<typeof spendPacingSchema>;

/** Revenue split by acquisition source. */
export const revenueBySourceSchema = z.object({
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  date_range: dateRangeSchema,
  sources: z.array(
    z.object({
      source: z.string().min(1),
      revenue_cents: z.number().int().nonnegative(),
      customers: z.number().int().nonnegative(),
    }),
  ),
});
export type RevenueBySource = z.infer<typeof revenueBySourceSchema>;

/** Audit provenance attached to every displayed number (R10). */
export const auditProvenanceSchema = z.object({
  source_labels: z.array(z.string()),
  batch_ids: z.array(z.string()),
  date_range: dateRangeSchema,
});
export type AuditProvenance = z.infer<typeof auditProvenanceSchema>;
