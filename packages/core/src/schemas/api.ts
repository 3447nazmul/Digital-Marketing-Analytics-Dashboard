/**
 * REST API contracts (plan section 5.2, /api/v1/*).
 * All endpoints require Authorization: Bearer <api_key> or a session
 * cookie, and return application/json. Implemented by P7; frozen here.
 */
import { z } from 'zod';
import {
  channelSchema,
  currencySchema,
  dataModeSchema,
  hexColorSchema,
  idSchema,
  isoDateSchema,
  isoDateTimeSchema,
} from './shared';
import { alertStatusSchema, alertTypeSchema } from './alerts';
import {
  webhookSubscriptionCreateSchema,
  webhookSubscriptionSchema,
} from './webhooks';

export { webhookSubscriptionCreateSchema, webhookSubscriptionSchema };

/** Error body for 4xx/5xx responses. */
export const errorResponseSchema = z.object({
  error: z.string().min(1),
  code: z.string().min(1),
  details: z.unknown().optional(),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** GET /api/v1/health — database + AI quota status. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  database: z.enum(['connected', 'error']),
  gemini_configured: z.boolean(),
  gemini_quota: z.enum(['ok', 'exhausted', 'unknown']),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Workspace creation body. */
export const workspaceCreateSchema = z.object({
  name: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-]*$/),
  currency: currencySchema.optional(),
  timezone: z.string().min(1).optional(),
  monthly_budget_cents: z.number().int().nonnegative().optional(),
  brand_logo_url: z.string().url().optional(),
  brand_primary_hex: hexColorSchema.optional(),
  brand_accent_hex: hexColorSchema.optional(),
});
export type WorkspaceCreate = z.infer<typeof workspaceCreateSchema>;

/** A workspace row (is_demo/ai_data_consent are booleans on the wire). */
export const workspaceSchema = z.object({
  id: idSchema,
  owner_id: idSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  is_demo: z.boolean(),
  currency: currencySchema,
  timezone: z.string().min(1),
  monthly_budget_cents: z.number().int().nonnegative().nullable(),
  brand_logo_url: z.string().nullable(),
  brand_primary_hex: hexColorSchema.nullable(),
  brand_accent_hex: hexColorSchema.nullable(),
  ai_data_consent: z.boolean(),
  created_at: isoDateTimeSchema,
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** Shared query params: workspace + date range. */
export const workspaceDateQuerySchema = z.object({
  workspace_id: idSchema,
  start_date: isoDateSchema,
  end_date: isoDateSchema,
});
export type WorkspaceDateQuery = z.infer<typeof workspaceDateQuerySchema>;

/** GET /api/v1/kpis query params. */
export const kpisQuerySchema = workspaceDateQuerySchema.extend({
  channel: z
    .enum(['overview', 'ga4', 'google_ads', 'meta_ads', 'social', 'email', 'seo'])
    .optional(),
});
export type KpisQuery = z.infer<typeof kpisQuerySchema>;

/** GET /api/v1/campaigns query params. */
export const campaignsQuerySchema = workspaceDateQuerySchema.extend({
  channel: channelSchema.optional(),
  sort_by: z.enum(['spend', 'conversions', 'cpl', 'roas']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type CampaignsQuery = z.infer<typeof campaignsQuerySchema>;

/** GET /api/v1/alerts query params. */
export const alertsQuerySchema = z.object({
  workspace_id: idSchema,
  status: alertStatusSchema.optional(),
});
export type AlertsQuery = z.infer<typeof alertsQuerySchema>;

/** GET /api/v1/anomalies query params. */
export const anomaliesQuerySchema = z.object({
  workspace_id: idSchema,
  lookback_days: z.coerce.number().int().min(1).max(365).optional(),
});
export type AnomaliesQuery = z.infer<typeof anomaliesQuerySchema>;

/** GET /api/v1/activity query params. */
export const activityQuerySchema = z.object({
  workspace_id: idSchema,
  limit: z.coerce.number().int().min(1).max(100).optional(),
  actor_type: z
    .enum(['user', 'autonomous_worker', 'mcp_agent', 'api_client'])
    .optional(),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

/** POST /api/v1/ai/ask request body (plan section 5.2). */
export const aiAskRequestSchema = z.object({
  workspace_id: idSchema,
  question: z.string().min(1),
  start_date: isoDateSchema.optional(),
  end_date: isoDateSchema.optional(),
});
export type AiAskRequest = z.infer<typeof aiAskRequestSchema>;

/** AI answer statuses (R21: quota exhaustion is explicit, never faked). */
export const aiStatusSchema = z.enum([
  'generated',
  'fallback_no_quota',
  'skipped',
]);
export type AiStatus = z.infer<typeof aiStatusSchema>;

/** POST /api/v1/ai/ask response body. */
export const aiAskResponseSchema = z.object({
  answer: z.string(),
  unanswerable: z.boolean(),
  ai_status: aiStatusSchema,
  grounded_metrics: z.array(
    z.object({
      key: z.string().min(1),
      value: z.number().finite().nullable(),
      source: z.string().min(1),
    }),
  ),
});
export type AiAskResponse = z.infer<typeof aiAskResponseSchema>;

/** POST /api/v1/reports request body (plan section 5.2). */
export const reportCreateSchema = z.object({
  workspace_id: idSchema,
  period_start: isoDateSchema,
  period_end: isoDateSchema,
  format: z.enum(['json', 'pdf']),
  include_ai_summary: z.boolean().optional(),
});
export type ReportCreate = z.infer<typeof reportCreateSchema>;

/** POST /api/v1/reports response body. */
export const reportCreateResponseSchema = z.object({
  report_id: idSchema,
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  ai_status: aiStatusSchema,
  pdf_url: z.string().optional(),
  share_url: z.string().optional(),
});
export type ReportCreateResponse = z.infer<typeof reportCreateResponseSchema>;

/** GET /api/v1/campaigns list item. */
export const campaignListItemSchema = z.object({
  id: idSchema,
  name: z.string(),
  channel: channelSchema,
  status: z.string(),
  spend_cents: z.number().int().nonnegative(),
  leads: z.number().int().nonnegative(),
  conversions: z.number().int().nonnegative(),
  cpl_cents: z.number().finite().nullable(),
  roas: z.number().finite().nullable(),
  sources: z.array(z.string()),
});
export type CampaignListItem = z.infer<typeof campaignListItemSchema>;

/** GET /api/v1/campaigns response body. */
export const campaignsResponseSchema = z.object({
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  campaigns: z.array(campaignListItemSchema),
});
export type CampaignsResponse = z.infer<typeof campaignsResponseSchema>;

/** GET /api/v1/activity response entry. */
export const activityEntrySchema = z.object({
  id: idSchema,
  actor_type: z.enum(['user', 'autonomous_worker', 'mcp_agent', 'api_client']),
  actor_id: z.string(),
  action: z.string(),
  status: z.enum(['success', 'failed', 'skipped_quota', 'blocked_policy']),
  summary: z.string(),
  created_at: isoDateTimeSchema,
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

/** GET /api/v1/activity response body. */
export const activityResponseSchema = z.object({
  workspace_id: idSchema,
  entries: z.array(activityEntrySchema),
});
export type ActivityResponse = z.infer<typeof activityResponseSchema>;

/** GET /api/v1/alerts response body. */
export const alertsResponseSchema = z.object({
  workspace_id: idSchema,
  alerts: z.array(
    z.object({
      id: idSchema,
      type: alertTypeSchema,
      severity: z.enum(['info', 'warning', 'critical']),
      kpi_key: z.string(),
      title: z.string(),
      observed_value: z.number().finite().nullable(),
      expected_value: z.number().finite().nullable(),
      status: alertStatusSchema,
      created_at: isoDateTimeSchema,
    }),
  ),
});
export type AlertsResponse = z.infer<typeof alertsResponseSchema>;
