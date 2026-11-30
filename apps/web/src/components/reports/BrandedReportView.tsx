/**
 * Branded report view — print-ready report template (P6).
 *
 * VERIFIED 2026-11-29 (Chief): compiles inside the real Next.js app
 * (`next build` green, web `tsc --noEmit` 0 errors) with next/react/
 * recharts installed. Written against the Neon plan (§2, §4) and the
 * frozen ReportSnapshot shape from packages/core/src/reports/builder.ts.
 *
 * - Client component: Recharts needs the browser to render SVG charts.
 * - The snapshot type is imported (type-only) from @dmad/core so there is
 *   exactly one source of truth for the shape; the value-level data comes
 *   from the server print route, never from a second fetch.
 * - White-label theming comes from the snapshot's brand colours via CSS
 *   variables, with the same fallbacks as format.ts (sanitizeHex).
 * - Demo workspaces always show the non-dismissible demo banner (R25).
 * - Values mirror formatReportValue in packages/core/src/reports/format.ts;
 *   keep the two in sync until apps/web can import the core formatter.
 * - Responsive: the KPI grid collapses to one column on narrow screens
 *   (R26); print CSS keeps the report to clean A4 pages.
 */
'use client';

import type { CSSProperties } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ReportSnapshot } from '@dmad/core';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function brandHex(
  value: string | null,
  fallback: string,
): string {
  return value !== null && HEX_COLOR_RE.test(value) ? value : fallback;
}

function formatValue(
  value: number | null,
  unit: 'count' | 'currency_cents' | 'ratio',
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

const CHANNEL_TITLES: Record<string, string> = {
  ga4: 'Website / GA4',
  google_ads: 'Google Ads',
  meta_ads: 'Meta Ads',
  social: 'Social / LinkedIn',
  email: 'Email',
  seo: 'SEO',
  crm_revenue: 'CRM & Revenue',
};

export default function BrandedReportView({
  snapshot,
}: {
  snapshot: ReportSnapshot;
}) {
  const primary = brandHex(snapshot.workspace.brand_primary_hex, '#E85D00');
  const accent = brandHex(snapshot.workspace.brand_accent_hex, '#0F2A43');
  const currency = snapshot.workspace.currency;
  const theme = {
    '--brand-primary': primary,
    '--brand-accent': accent,
  } as CSSProperties;

  const chartData = snapshot.daily.map((day) => ({
    date: day.date.slice(5),
    spend: day.spend_cents / 100,
    leads: day.leads,
  }));

  const allBatchIds = [
    ...new Set(snapshot.overview.kpis.flatMap((kpi) => kpi.batch_ids)),
  ];
  const allSourceLabels = [
    ...new Set(snapshot.overview.kpis.flatMap((kpi) => kpi.source_labels)),
  ];

  return (
    <article className="report" style={theme}>
      <style>{`
        .report { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #16130e; max-width: 960px; margin: 0 auto; padding: 24px; }
        .report-header { background: var(--brand-primary); color: #fff; padding: 20px; border-radius: 8px; }
        .report-header h1 { margin: 0 0 4px; font-size: 22px; }
        .report-header p { margin: 2px 0; }
        .report-logo { max-height: 48px; margin-bottom: 8px; }
        .demo-banner { background: #fef3c7; border: 1px solid #f59e0b; padding: 10px 12px; border-radius: 6px; font-weight: 700; margin: 16px 0 0; }
        .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin: 16px 0; }
        .kpi-card { border: 1px solid #e5e0d5; border-top: 4px solid var(--brand-accent); border-radius: 8px; padding: 12px; }
        .kpi-card h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; }
        .kpi-value { margin: 0; font-size: 22px; font-weight: 700; }
        .kpi-meta { margin: 4px 0 0; font-size: 12px; color: #57534e; }
        .report h2 { font-size: 17px; margin: 24px 0 6px; color: var(--brand-accent); }
        .report table { border-collapse: collapse; width: 100%; margin: 8px 0 20px; }
        .report th, .report td { border: 1px solid #e5e0d5; padding: 6px 8px; text-align: left; font-size: 13px; }
        .report th { background: #faf5ee; }
        .report footer { margin-top: 24px; font-size: 12px; color: #57534e; border-top: 1px solid #e5e0d5; padding-top: 8px; }
        @media print {
          .report { max-width: none; padding: 0; }
          .kpi-grid { grid-template-columns: repeat(4, 1fr); }
        }
      `}</style>

      <header className="report-header">
        {snapshot.workspace.brand_logo_url !== null && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="report-logo"
            src={snapshot.workspace.brand_logo_url}
            alt=""
          />
        )}
        <h1>{snapshot.title}</h1>
        <p>
          {snapshot.workspace.name} &middot; {snapshot.period_start} to{' '}
          {snapshot.period_end}
        </p>
        <p>
          Currency: {currency} &middot; Timezone:{' '}
          {snapshot.workspace.timezone}
        </p>
      </header>

      {snapshot.data_mode === 'demo' && (
        <p className="demo-banner">
          SAMPLE DEMO DATA — Sample figures only, not real business results.
        </p>
      )}

      <div className="kpi-grid">
        {snapshot.overview.kpis.map((kpi) => (
          <section className="kpi-card" key={kpi.key}>
            <h3>{kpi.label}</h3>
            <p className="kpi-value">
              {formatValue(kpi.value, kpi.unit, kpi.key, kpi.currency ?? currency)}
            </p>
            <p className="kpi-meta">
              {kpi.delta_pct === null
                ? 'No previous-period comparison'
                : `${kpi.delta_pct >= 0 ? '+' : ''}${kpi.delta_pct.toFixed(1)}% vs previous period`}
            </p>
            <p className="kpi-meta">
              Sources: {kpi.source_labels.join(', ') || 'none'}
            </p>
          </section>
        ))}
      </div>

      <section>
        <h2>Daily trend</h2>
        <div style={{ width: '100%', height: 280 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" />
              <YAxis yAxisId="spend" orientation="left" />
              <YAxis yAxisId="leads" orientation="right" allowDecimals={false} />
              <Tooltip />
              <Legend />
              <Bar
                yAxisId="spend"
                dataKey="spend"
                name={`Spend (${currency})`}
                fill={primary}
              />
              <Line
                yAxisId="leads"
                type="monotone"
                dataKey="leads"
                name="Leads"
                stroke={accent}
                strokeWidth={2}
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      {(
        Object.entries(snapshot.channels) as Array<
          [keyof typeof snapshot.channels, (typeof snapshot.channels)['ga4']]
        >
      ).map(([channel, report]) => (
        <section key={channel}>
          <h2>{CHANNEL_TITLES[channel] ?? channel}</h2>
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {report.kpis.map((kpi) => (
                <tr key={kpi.key}>
                  <td>{kpi.label}</td>
                  <td>
                    {formatValue(
                      kpi.value,
                      kpi.unit,
                      kpi.key,
                      kpi.currency ?? currency,
                    )}
                  </td>
                </tr>
              ))}
              {report.diagnostics.map((diagnostic) => (
                // Diagnostics reuse their KPI family's `key` (frozen P3
                // design: the label carries the meaning), so the key
                // must include the label or React warns about duplicate
                // keys and may omit rows from the printed report.
                <tr key={`${diagnostic.key}:${diagnostic.label}`}>
                  <td>{diagnostic.label} (diagnostic)</td>
                  <td>
                    {formatValue(
                      diagnostic.value,
                      diagnostic.unit,
                      diagnostic.key,
                      currency,
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      <section>
        <h2>Revenue by source</h2>
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Revenue</th>
              <th>Customers</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.revenue_by_source.sources.map((source) => (
              <tr key={source.source}>
                <td>{source.source}</td>
                <td>
                  {formatValue(
                    source.revenue_cents,
                    'currency_cents',
                    'revenue_by_source',
                    currency,
                  )}
                </td>
                <td>{source.customers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Spend pacing</h2>
        {snapshot.pacing === null ? (
          <p>
            No monthly budget is set, so spend pacing is not available.
          </p>
        ) : (
          <p>
            Budget{' '}
            {formatValue(
              snapshot.pacing.budget_cents,
              'currency_cents',
              'spend_vs_budget_pacing',
              currency,
            )}
            , spent{' '}
            {formatValue(
              snapshot.pacing.spent_cents,
              'currency_cents',
              'spend_vs_budget_pacing',
              currency,
            )}{' '}
            (
            {snapshot.pacing.pacing_ratio === null
              ? 'no pacing ratio'
              : `${(snapshot.pacing.pacing_ratio * 100).toFixed(1)}% of budget`}
            ).
          </p>
        )}
      </section>

      {snapshot.ecommerce_kpis.length > 0 && (
        <section>
          <h2>E-commerce</h2>
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.ecommerce_kpis.map((kpi) => (
                <tr key={kpi.key}>
                  <td>{kpi.label}</td>
                  <td>
                    {formatValue(
                      kpi.value,
                      kpi.unit,
                      kpi.key,
                      kpi.currency ?? currency,
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {snapshot.ai_summary !== null && (
        <section>
          <h2>Summary</h2>
          <p>{snapshot.ai_summary}</p>
        </section>
      )}
      {snapshot.ai_summary === null &&
        snapshot.ai_status === 'fallback_no_quota' && (
          <section>
            <h2>Summary</h2>
            <p>
              An AI summary was requested but is unavailable (no key or
              quota exhausted). The figures in this report are complete
              without it.
            </p>
          </section>
        )}

      <footer>
        <p>
          Sources: {allSourceLabels.join(', ') || 'none'} &middot; Import
          batches: {allBatchIds.join(', ') || 'none'}
        </p>
        <p>
          Generated {snapshot.generated_at} &middot; Report{' '}
          {snapshot.report_id}
        </p>
      </footer>
    </article>
  );
}
