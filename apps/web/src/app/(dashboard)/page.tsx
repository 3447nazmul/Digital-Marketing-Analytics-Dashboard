/**
 * Owner Overview (P8, R1): exactly the engine's 8 starter KPIs, spend
 * pacing, revenue by source, and the daily trend. Every number carries
 * its sources in the card popover (R10); breaching KPIs link to their
 * alert (R27); demo workspaces show the non-dismissible banner (R25).
 */
import {
  computeSpendPacing,
  getDailySpendAndLeads,
  getOverviewKpis,
  getRevenueBySource,
} from '@dmad/core';
import { brandThemeStyle } from '../../lib/brand';
import DemoBadge from '../../components/layout/DemoBadge';
import NoWorkspace from '../../components/layout/NoWorkspace';
import KpiCard from '../../components/kpi/KpiCard';
import PacingBar from '../../components/kpi/PacingBar';
import RangeForm from '../../components/kpi/RangeForm';
import TrendChart from '../../components/kpi/TrendChart';
import { formatKpiDisplay } from '../../components/kpi/kpi-format';
import { loadPageContext, type SearchParams } from '../page-context';
import {
  ensureDb,
  readOpenAlertsByKey,
} from '../workspace-data';

export const dynamic = 'force-dynamic';

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const ctx = loadPageContext(await searchParams);
  if (ctx === null) {
    return <NoWorkspace />;
  }
  const db = ensureDb();
  const { workspace, range, dataMode, theme } = ctx;
  const overview = getOverviewKpis(db, workspace.id, range);
  const pacing = computeSpendPacing(
    db,
    workspace.id,
    range.start_date,
    range.end_date,
  );
  const revenue = getRevenueBySource(db, workspace.id, range);
  const daily = getDailySpendAndLeads(db, workspace.id, range);
  const trend = daily.map((day) => ({
    date: day.date,
    spend_cents: day.spendCents,
    leads: day.leads,
    cpl_cents: day.cplCents,
    has_data: day.hasData,
  }));
  const breaches = readOpenAlertsByKey(db, workspace.id);

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Overview — {workspace.name}</h1>
      <p className="page-lede">
        {range.start_date} to {range.end_date} · Currency {workspace.currency}
        · {dataMode === 'demo' ? 'Sample demo data' : 'Your own data'}
      </p>
      <DemoBadge dataMode={dataMode} />
      <RangeForm
        workspaceId={workspace.id}
        startDate={range.start_date}
        endDate={range.end_date}
        action="/"
      />
      <div className="kpi-grid">
        {overview.kpis.map((kpi) => {
          const breach = breaches.get(kpi.key);
          return (
            <KpiCard
              key={kpi.key}
              kpi={kpi}
              dateRange={range}
              workspaceId={workspace.id}
              breach={
                breach === undefined
                  ? null
                  : { alertId: breach.id, title: breach.title }
              }
            />
          );
        })}
      </div>
      <section className="card" aria-label="Spend pacing">
        <h2>Spend vs budget</h2>
        <PacingBar pacing={pacing} currency={workspace.currency} />
      </section>
      <section className="card" aria-label="Daily trend">
        <h2>Daily spend and leads</h2>
        {trend.every((day) => !day.has_data) ? (
          <p>
            No daily data in this range yet. Import a channel CSV or add
            figures by hand on the Data page.
          </p>
        ) : (
          <TrendChart daily={trend} currency={workspace.currency} />
        )}
      </section>
      <section className="card" aria-label="Revenue by source">
        <h2>Revenue by source</h2>
        {revenue.sources.length === 0 ? (
          <p>No revenue recorded in this range yet.</p>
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
    </div>
  );
}
