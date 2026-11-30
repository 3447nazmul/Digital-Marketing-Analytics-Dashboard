/**
 * Goals, alerts, anomalies, and recommendations contracts (plan sections
 * 4–5). Recommendations are drafts until the owner decides (R14–R16);
 * the decision endpoint is the only path from draft to approved/rejected.
 */
import { z } from 'zod';
import {
  channelSchema,
  dataModeSchema,
  idSchema,
  isoDateSchema,
  isoDateTimeSchema,
  kpiKeySchema,
} from './shared';

export const goalOperatorSchema = z.enum(['lte', 'gte']);
export type GoalOperator = z.infer<typeof goalOperatorSchema>;

export const goalPeriodSchema = z.enum(['daily', 'weekly', 'monthly']);
export type GoalPeriod = z.infer<typeof goalPeriodSchema>;

/** POST /api/v1/goals request body (plan section 5.2). */
export const goalCreateSchema = z.object({
  workspace_id: idSchema,
  channel: channelSchema.nullable().optional(),
  kpi_key: kpiKeySchema,
  operator: goalOperatorSchema,
  target_value: z.number().finite(),
  period: goalPeriodSchema,
});
export type GoalCreate = z.infer<typeof goalCreateSchema>;

/** A stored goal row. */
export const goalSchema = goalCreateSchema.extend({
  id: idSchema,
  active: z.boolean(),
});
export type Goal = z.infer<typeof goalSchema>;

export const alertTypeSchema = z.enum(['goal_breach', 'anomaly']);
export type AlertType = z.infer<typeof alertTypeSchema>;

export const alertSeveritySchema = z.enum(['info', 'warning', 'critical']);
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;

export const alertStatusSchema = z.enum(['open', 'acknowledged', 'resolved']);
export type AlertStatus = z.infer<typeof alertStatusSchema>;

/** A stored alert row. */
export const alertSchema = z.object({
  id: idSchema,
  workspace_id: idSchema,
  type: alertTypeSchema,
  severity: alertSeveritySchema,
  channel: channelSchema.nullable(),
  kpi_key: kpiKeySchema,
  title: z.string().min(1),
  explanation: z.string(),
  observed_value: z.number().finite().nullable(),
  expected_value: z.number().finite().nullable(),
  date_range_start: isoDateSchema,
  date_range_end: isoDateSchema,
  status: alertStatusSchema,
  created_at: isoDateTimeSchema,
});
export type Alert = z.infer<typeof alertSchema>;

/** PATCH /api/v1/alerts request body. */
export const alertPatchSchema = z.object({
  alert_id: idSchema,
  status: z.enum(['acknowledged', 'resolved']),
});
export type AlertPatch = z.infer<typeof alertPatchSchema>;

/** One deterministic anomaly finding (robust Z-score, plan section 4). */
export const anomalySchema = z.object({
  id: idSchema,
  channel: channelSchema,
  kpi_key: kpiKeySchema,
  severity: alertSeveritySchema,
  observed_value: z.number().finite(),
  baseline_median: z.number().finite(),
  z_score: z.number().finite(),
  date: isoDateSchema,
  plain_explanation: z.string().min(1),
});
export type Anomaly = z.infer<typeof anomalySchema>;

/** Anomaly report (GET /api/v1/anomalies, MCP anomaly_report). */
export const anomalyReportSchema = z.object({
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  anomalies: z.array(anomalySchema),
});
export type AnomalyReport = z.infer<typeof anomalyReportSchema>;

/**
 * Recommendation action types. Only advisory_only is safe to describe as
 * "no platform effect"; every other type still needs explicit owner
 * approval before anything happens (R14–R16).
 */
export const recommendationActionTypeSchema = z.enum([
  'advisory_only',
  'budget_shift',
  'campaign_edit',
  'client_message',
]);
export type RecommendationActionType = z.infer<
  typeof recommendationActionTypeSchema
>;

export const recommendationStatusSchema = z.enum([
  'draft',
  'approved',
  'rejected',
  'executed_manually',
]);
export type RecommendationStatus = z.infer<typeof recommendationStatusSchema>;

/** A stored recommendation row. evidence_json must parse as JSON. */
export const recommendationSchema = z.object({
  id: idSchema,
  workspace_id: idSchema,
  title: z.string().min(1),
  rationale: z.string(),
  action_type: recommendationActionTypeSchema,
  expected_impact_score: z.number().finite(),
  evidence_json: z.string().refine(
    (value) => {
      try {
        JSON.parse(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'evidence_json must be valid JSON text' },
  ),
  status: recommendationStatusSchema,
  decided_by: idSchema.nullable(),
  decided_at: isoDateTimeSchema.nullable(),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

/** POST /api/v1/recommendations/:id/decision request body. */
export const recommendationDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().optional(),
});
export type RecommendationDecision = z.infer<
  typeof recommendationDecisionSchema
>;
