/**
 * Shared primitives for all Zod contracts (frozen by P1, contract-first).
 *
 * Wire format rule: every schema in packages/core/src/schemas uses the
 * snake_case field names from plan section 5 (workspace_id, data_mode,
 * batch_id, ...). Internal TypeScript code (Drizzle rows, engine results)
 * uses camelCase; mapping happens at the API/MCP boundary (P7/P10).
 */
import { z } from 'zod';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Strict YYYY-MM-DD calendar check. A regex alone is not enough: some
 * engines roll month 13 / day 40 over into the next month when parsing,
 * so the components are validated by hand (no rollover allowed).
 */
export function isValidCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const parts = value.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** Calendar date, YYYY-MM-DD. Must be a real calendar date. */
export const isoDateSchema = z
  .string()
  .regex(ISO_DATE_RE, 'expected YYYY-MM-DD')
  .refine(isValidCalendarDate, 'expected a real calendar date');

/** ISO-8601 UTC timestamp string. */
export const isoDateTimeSchema = z
  .string()
  .regex(ISO_DATETIME_RE, 'expected ISO-8601 timestamp');

/** Non-empty identifier string. */
export const idSchema = z.string().min(1);

/** "demo" for sample data, "real" for the user's own data (R6). */
export const dataModeSchema = z.enum(['demo', 'real']);
export type DataMode = z.infer<typeof dataModeSchema>;

/** Marketing channels, including the CRM/revenue roll-up channel. */
export const channelSchema = z.enum([
  'ga4',
  'google_ads',
  'meta_ads',
  'social',
  'email',
  'seo',
  'crm_revenue',
]);
export type Channel = z.infer<typeof channelSchema>;

/** How a data source feeds the dashboard (R22: never fake "live"). */
export const sourceTypeSchema = z.enum(['csv', 'manual', 'demo', 'oauth_api']);
export type SourceType = z.infer<typeof sourceTypeSchema>;

/** Metric classification (R8/R9): KPI inputs, diagnostics, or signals. */
export const metricClassSchema = z.enum(['kpi_input', 'diagnostic', 'signal']);
export type MetricClass = z.infer<typeof metricClassSchema>;

/** Metric value units (R11: money is integer minor units). */
export const metricUnitSchema = z.enum(['count', 'currency_cents', 'ratio']);
export type MetricUnit = z.infer<typeof metricUnitSchema>;

/** Three-letter ISO currency code, e.g. USD. */
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);

/** CSS hex colour, e.g. #E85D00. */
export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** Inclusive date range; start must not be after end. */
export const dateRangeSchema = z
  .object({
    start_date: isoDateSchema,
    end_date: isoDateSchema,
  })
  .refine((range) => range.start_date <= range.end_date, {
    message: 'start_date must not be after end_date',
  });
export type DateRange = z.infer<typeof dateRangeSchema>;

/**
 * KPI keys. The 8 starter Owner Overview keys plus every per-channel key
 * from plan section 4. Platform metrics keep distinct names (R7): GA4
 * ga4_key_events is never the same key as Google Ads google_ads_conversions.
 */
export const kpiKeySchema = z.enum([
  // Owner overview (starter set)
  'leads',
  'cpl',
  'lead_to_customer_rate',
  'cac',
  'spend_vs_budget_pacing',
  'revenue_by_source',
  'roas',
  'conversion_rate',
  // GA4
  'ga4_key_events',
  'ga4_conversion_rate',
  'ga4_organic_key_events',
  // Google Ads
  'google_ads_cost_per_qualified_conversion',
  'google_ads_conversions',
  // Meta Ads
  'meta_cost_per_result',
  'meta_results',
  // Social / LinkedIn
  'linkedin_cost_per_qualified_lead',
  // Email
  'email_unique_clicks',
  'email_conversions',
  'email_unsubscribes',
  'email_open_rate',
  // SEO
  'seo_non_brand_organic_clicks',
  // E-commerce overlay
  'margin_after_ad_spend',
  'new_vs_repeat_customers',
]);
export type KpiKey = z.infer<typeof kpiKeySchema>;

/** The 8 starter Owner Overview KPI keys, in display order. */
export const OVERVIEW_KPI_KEYS: readonly KpiKey[] = [
  'leads',
  'cpl',
  'lead_to_customer_rate',
  'cac',
  'spend_vs_budget_pacing',
  'revenue_by_source',
  'roas',
  'conversion_rate',
];
