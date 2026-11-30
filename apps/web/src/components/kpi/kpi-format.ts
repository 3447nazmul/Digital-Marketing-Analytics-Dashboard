/**
 * KPI display formatting for the dashboard UI (P8).
 *
 * Pure module: no imports from @dmad/core, so client components can use
 * it without pulling better-sqlite3 into a browser bundle. The value
 * rules mirror formatReportValue in
 * packages/core/src/reports/format.ts; keep the two in sync.
 */
import type { DateRange } from '@dmad/core';

export type DisplayUnit = 'count' | 'currency_cents' | 'ratio';

/**
 * Format one KPI value for display. Null means "no usable data" (R11)
 * and is always rendered as the words "No data yet", never 0.
 */
export function formatKpiDisplay(
  value: number | null,
  unit: DisplayUnit,
  key: string,
  currency: string,
): string {
  if (value === null) {
    return 'No data yet';
  }
  if (unit === 'currency_cents') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
    }).format(value / 100);
  }
  if (unit === 'ratio') {
    if (
      key === 'lead_to_customer_rate' ||
      key === 'conversion_rate' ||
      key === 'ga4_conversion_rate' ||
      key === 'spend_vs_budget_pacing'
    ) {
      return `${(value * 100).toFixed(1)}%`;
    }
    if (key === 'roas') {
      return `${value.toFixed(2)}x`;
    }
    return value.toFixed(2);
  }
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 0,
  }).format(value);
}

/** Format a period-over-period delta, or null when there is none. */
export function formatDeltaPct(deltaPct: number | null): string {
  if (deltaPct === null) {
    return 'No previous-period comparison';
  }
  const sign = deltaPct >= 0 ? '+' : '';
  return `${sign}${deltaPct.toFixed(1)}% vs previous period`;
}

/**
 * Audit provenance line for a KPI card popover (R10): source labels,
 * import batch IDs, and the exact date range, in plain language.
 */
export function provenanceText(
  sourceLabels: readonly string[],
  batchIds: readonly string[],
  dateRange: DateRange,
): string {
  const sources = sourceLabels.length > 0 ? sourceLabels.join(', ') : 'none';
  const batches = batchIds.length > 0 ? batchIds.join(', ') : 'none';
  return (
    `Sources: ${sources}. Import batches: ${batches}. ` +
    `Date range: ${dateRange.start_date} to ${dateRange.end_date}.`
  );
}

/**
 * Format a grounded AI metric value. Grounded metrics carry no unit,
 * so the unit is inferred from the key name only: keys ending in
 * `_cents` are money (minor units), rate keys are ratios, everything
 * else is a plain count. Null stays "no data yet" — never zero.
 */
export function formatGroundedValue(
  key: string,
  value: number | null,
  currency: string,
): string {
  if (value === null) {
    return 'No data yet';
  }
  if (key.endsWith('_cents')) {
    return formatKpiDisplay(value, 'currency_cents', key, currency);
  }
  if (key.endsWith('_rate') || key.includes('rate')) {
    return formatKpiDisplay(value, 'ratio', key, currency);
  }
  return formatKpiDisplay(value, 'count', key, currency);
}

/** Human-readable channel names for navigation and headings (R24). */
export const CHANNEL_LABELS: Record<string, string> = {
  ga4: 'Website / GA4',
  google_ads: 'Google Ads',
  meta_ads: 'Meta Ads',
  social: 'Social / LinkedIn',
  email: 'Email',
  seo: 'SEO',
  crm_revenue: 'CRM & Revenue',
};

export const CHANNEL_ORDER: string[] = [
  'ga4',
  'google_ads',
  'meta_ads',
  'social',
  'email',
  'seo',
  'crm_revenue',
];
