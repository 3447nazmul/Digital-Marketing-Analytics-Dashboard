/**
 * Shared presentation helpers for branded reports (P6).
 *
 * These are pure display functions used by both the standalone print HTML
 * (pdf-renderer.ts) and the email bodies (emailer.ts). The React print
 * view (BrandedReportView.tsx) mirrors formatReportValue locally because
 * apps/web is not wired to @dmad/core yet; keep the two in sync.
 */
import type { KpiKey, MetricUnit } from '../schemas/shared';

/** Escape a string for safe interpolation into HTML (no raw markup). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Return the workspace brand colour when it is a valid #RRGGBB hex,
 * otherwise the fallback. Brand colours are cosmetic: an invalid value
 * must never break a report, it only loses the custom colour.
 */
export function sanitizeHex(
  value: string | null | undefined,
  fallback: string,
): string {
  if (value !== null && value !== undefined && HEX_COLOR_RE.test(value)) {
    return value;
  }
  return fallback;
}

/** KPI keys whose ratio values read naturally as percentages. */
const PERCENT_KEYS: ReadonlySet<KpiKey> = new Set([
  'lead_to_customer_rate',
  'conversion_rate',
  'ga4_conversion_rate',
  'spend_vs_budget_pacing',
]);

/**
 * Display string for one KPI value (R24: plain business language).
 * Null means "no data yet" — never 0, never a guess (R11).
 * - currency_cents: money in the workspace currency (minor -> major units).
 * - ratio: percentages for rates/pacing, a multiplier for ROAS, plain
 *   decimals otherwise.
 * - count: whole numbers with thousands separators.
 */
export function formatReportValue(
  value: number | null,
  unit: MetricUnit,
  options: { key: KpiKey; currency?: string },
): string {
  if (value === null) {
    return 'No data yet';
  }
  if (unit === 'currency_cents') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: options.currency ?? 'USD',
    }).format(value / 100);
  }
  if (unit === 'ratio') {
    if (PERCENT_KEYS.has(options.key)) {
      return `${(value * 100).toFixed(1)}%`;
    }
    if (options.key === 'roas') {
      return `${value.toFixed(2)}x`;
    }
    return value.toFixed(2);
  }
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 0,
  }).format(value);
}
