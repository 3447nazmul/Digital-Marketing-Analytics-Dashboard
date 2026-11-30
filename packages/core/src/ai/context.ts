/**
 * Shared helpers for the AI layer (P5): workspace context, date math,
 * and plain-language number formatting.
 *
 * Honesty rules applied here (R10, R11, R19): money is formatted from
 * integer minor units with the workspace currency, ratios are shown as
 * percentages, and a missing value is always rendered as "no data" —
 * never as zero.
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import { WorkspaceNotFoundError } from '../db/demo-guard';
import { workspaces } from '../db/schema';
import type { DataMode, KpiKey, MetricUnit } from '../schemas/shared';

/** The workspace facts every AI function needs before it may proceed. */
export interface WorkspaceContext {
  workspaceId: string;
  dataMode: DataMode;
  currency: string;
  aiDataConsent: boolean;
  name: string;
}

/**
 * Read a workspace's context row. Throws WorkspaceNotFoundError when the
 * workspace does not exist. Callers must check `aiDataConsent` before
 * sending anything to the Gemini API (R23).
 */
export function readWorkspaceContext(
  db: AppDatabase,
  workspaceId: string,
): WorkspaceContext {
  const row = db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (row === undefined) {
    throw new WorkspaceNotFoundError(workspaceId);
  }
  return {
    workspaceId: row.id,
    dataMode: row.isDemo === 1 ? 'demo' : 'real',
    currency: row.currency,
    aiDataConsent: row.aiDataConsent === 1,
    name: row.name,
  };
}

function toUtcMs(date: string): number {
  const parts = date.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`invalid date: ${date}`);
  }
  return Date.UTC(year, month - 1, day);
}

function fromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Shift a YYYY-MM-DD date by a signed number of days. */
export function addDaysToDate(date: string, days: number): string {
  return fromUtcMs(toUtcMs(date) + days * 86_400_000);
}

/** Format integer minor units as money in the workspace currency (R11). */
export function formatMoney(minorUnits: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(minorUnits / 100);
  } catch {
    return `${(minorUnits / 100).toFixed(2)} ${currency}`;
  }
}

/** Format a KPI value for plain-language text. Null is "no data", never 0. */
export function formatKpiValue(
  value: number | null,
  unit: MetricUnit,
  currency?: string,
): string {
  if (value === null) {
    return 'no data';
  }
  if (unit === 'currency_cents') {
    return formatMoney(value, currency ?? 'USD');
  }
  if (unit === 'ratio') {
    return `${(value * 100).toFixed(1)}%`;
  }
  return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
}

/** Format a period-over-period delta for plain-language text. */
export function formatDelta(deltaPct: number | null): string {
  if (deltaPct === null) {
    return 'no previous-period comparison';
  }
  const sign = deltaPct > 0 ? '+' : deltaPct < 0 ? '-' : '';
  return `${sign}${Math.abs(deltaPct).toFixed(1)}%`;
}

/**
 * What import would provide a metric, used when data is missing (R20):
 * the answer names the gap instead of guessing.
 */
export const METRIC_CHANNEL_HINTS: Record<KpiKey, string> = {
  leads: 'a CRM leads export',
  cpl: 'an ad spend export plus a CRM leads export',
  lead_to_customer_rate: 'a CRM leads and customers export',
  cac: 'an ad spend export plus a CRM customers export',
  spend_vs_budget_pacing: 'a monthly budget in workspace settings plus an ad spend export',
  revenue_by_source: 'a CRM revenue export',
  roas: 'an ad spend export plus a CRM revenue export',
  conversion_rate: 'a GA4 export with sessions and key events',
  ga4_key_events: 'a GA4 export',
  ga4_conversion_rate: 'a GA4 export with sessions and key events',
  ga4_organic_key_events: 'a GA4 export with organic key events',
  google_ads_cost_per_qualified_conversion: 'a Google Ads export with spend and conversions',
  google_ads_conversions: 'a Google Ads export',
  meta_cost_per_result: 'a Meta Ads export with spend and results',
  meta_results: 'a Meta Ads export',
  linkedin_cost_per_qualified_lead: 'a social/LinkedIn export with spend and leads',
  email_unique_clicks: 'an email export with unique clicks',
  email_conversions: 'an email export with conversions',
  email_unsubscribes: 'an email export with unsubscribes',
  email_open_rate: 'an email export with sends and opens',
  seo_non_brand_organic_clicks: 'a Search Console export with non-brand clicks',
  margin_after_ad_spend: 'an ad spend export plus a CRM revenue export',
  new_vs_repeat_customers: 'a CRM export that separates new and repeat customers',
};
