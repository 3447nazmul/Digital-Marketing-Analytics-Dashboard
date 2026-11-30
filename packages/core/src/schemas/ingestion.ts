/**
 * Ingestion contracts (CSV upload + manual entry), plan sections 4–5.
 * Metric names are the fixture contract shared with the KPI engine (P3):
 * spend_cents, leads, new_customers, revenue_cents. See test-utils/fixtures.
 */
import { z } from 'zod';
import {
  channelSchema,
  idSchema,
  isoDateSchema,
  metricClassSchema,
  metricUnitSchema,
} from './shared';

/** One validated CSV data row, before it becomes daily_metrics rows. */
export const csvMetricRowSchema = z.object({
  channel: channelSchema,
  metric_date: isoDateSchema,
  metric_name: z.string().min(1),
  metric_value: z.number().finite(),
  unit: metricUnitSchema,
  metric_class: metricClassSchema,
  campaign_id: idSchema.optional(),
  campaign_name: z.string().min(1).optional(),
});
export type CsvMetricRow = z.infer<typeof csvMetricRowSchema>;

/** A parsed CSV file ready for import (P2 validates columns first). */
export const csvImportRequestSchema = z.object({
  workspace_id: idSchema,
  channel: channelSchema,
  filename: z.string().min(1),
  rows: z.array(csvMetricRowSchema).min(1),
});
export type CsvImportRequest = z.infer<typeof csvImportRequestSchema>;

/** One hand-entered metric value (plan section 5.2 manual entry). */
export const manualMetricSchema = z.object({
  metric_name: z.string().min(1),
  metric_value: z.number().finite(),
  unit: metricUnitSchema,
});
export type ManualMetric = z.infer<typeof manualMetricSchema>;

/** POST /api/v1/ingest/manual request body (plan section 5.2). */
export const manualEntryRequestSchema = z.object({
  workspace_id: idSchema,
  channel: channelSchema,
  metric_date: isoDateSchema,
  metrics: z.array(manualMetricSchema).min(1),
  campaign_id: idSchema.optional(),
});
export type ManualEntryRequest = z.infer<typeof manualEntryRequestSchema>;

/** Result of an import: one import_batches row (plan section 5.2). */
export const importBatchResultSchema = z.object({
  batch_id: idSchema,
  rows_inserted: z.number().int().nonnegative(),
  rows_rejected: z.number().int().nonnegative(),
  date_min: isoDateSchema,
  date_max: isoDateSchema,
});
export type ImportBatchResult = z.infer<typeof importBatchResultSchema>;
