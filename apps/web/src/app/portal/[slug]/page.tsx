/**
 * Client portal (P8): read-only view of ONE workspace, reached by its
 * public slug. No navigation to owner pages, no forms, no actions.
 * Token verification is P7-owned; until it lands, the slug alone
 * scopes the view, and this page says nothing about access control
 * it does not enforce. Demo workspaces show the same non-dismissible
 * banner as the owner dashboard.
 */
import {
  computeSpendPacing,
  getOverviewKpis,
  getRevenueBySource,
} from '@dmad/core';
import { notFound } from 'next/navigation';
import { brandThemeStyle, resolveBrandTheme } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import KpiCard from '../../../components/kpi/KpiCard';
import PacingBar from '../../../components/kpi/PacingBar';
import { formatKpiDisplay } from '../../../components/kpi/kpi-format';
import {
  defaultDateRange,
  ensureDb,
  readReports,
  readWorkspaceBySlug,
} from '../../workspace-data';

export const dynamic = 'force-dynamic';

export default async function PortalPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const db = ensureDb();
  const workspace = readWorkspaceBySlug(db, slug);
  if (workspace === null) {
    notFound();
  }
  const fallback = defaultDateRange(db, workspace.id);
  const range = { start_date: fallback.startDate, end_date: fallback.endDate };
  const dataMode = workspace.isDemo === 1 ? 'demo' : 'real';
  const overview = getOverviewKpis(db, workspace.id, range);
  const pacing = computeSpendPacing(
    db,
    workspace.id,
    range.start_date,
    range.end_date,
  );
  const revenue = getRevenueBySource(db, workspace.id, range);
  const reports = readReports(db, workspace.id);
  const theme = resolveBrandTheme(workspace);

  return (
    <div style={brandThemeStyle(theme)}>
      <header className="portal-header">
        {workspace.brandLogoUrl !== null && workspace.brandLogoUrl !== '' && (
          // The logo URL is the owner's own setting; no remote image is
          // fetched at build time.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={workspace.brandLogoUrl}
            alt={`${workspace.name} logo`}
            className="portal-logo"
          />
        )}
        <h1 className="page-title">{workspace.name}</h1>
        <p className="page-lede">
          Marketing overview · {range.start_date} to {range.end_date}
        </p>
      </header>
      <DemoBadge dataMode={dataMode} />
      <div className="kpi-grid">
        {overview.kpis.map((kpi) => (
          <KpiCard
            key={kpi.key}
            kpi={kpi}
            dateRange={range}
            workspaceId={workspace.id}
          />
        ))}
      </div>
      <section className="card" aria-label="Spend pacing">
        <h2>Spend vs budget</h2>
        <PacingBar pacing={pacing} currency={workspace.currency} />
      </section>
      <section className="card" aria-label="Revenue by source">
        <h2>Revenue by source</h2>
        {revenue.sources.length === 0 ? (
          <p>No revenue recorded in this period yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Source</th>
                <th>Revenue</th>
                <th>Customers</th>
              </tr>
            </thead>
            <tbody>
              {revenue.sources.map((source) => (
                <tr key={source.source}>
                  <td>{source.source}</td>
                  <td>
                    {formatKpiDisplay(
                      source.revenue_cents,
                      'currency_cents',
                      'revenue_by_source',
                      workspace.currency,
                    )}
                  </td>
                  <td>{source.customers}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" aria-label="Reports">
        <h2>Reports</h2>
        {reports.length === 0 ? (
          <p>No reports shared yet.</p>
        ) : (
          <ul>
            {reports.map((report) => (
              <li key={report.id}>
                <a href={`/reports/${report.id}/print`}>
                  {report.periodStart} to {report.periodEnd}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer className="portal-footer">
        <p>Powered by the Digital Marketing Analytics Dashboard.</p>
      </footer>
    </div>
  );
}
