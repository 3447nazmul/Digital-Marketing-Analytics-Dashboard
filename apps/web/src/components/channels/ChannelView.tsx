/**
 * Channel view (P8): the channel's KPIs as cards, then its
 * diagnostics in a table explicitly labelled diagnostic-only.
 * Signals (vanity metrics) never reach this component — the engine
 * (P3) excludes them (R8). Email open rate arrives as a diagnostic
 * and is labelled as one (R9).
 */
import type {
  ChannelReport,
  DateRange,
  EcommerceOverlay,
} from '@dmad/core';
import KpiCard from '../kpi/KpiCard';
import { CHANNEL_LABELS, formatKpiDisplay } from '../kpi/kpi-format';

export default function ChannelView({
  report,
  dateRange,
  workspaceId,
  currency,
  ecommerce,
}: {
  report: ChannelReport;
  dateRange: DateRange;
  workspaceId: string;
  currency: string;
  ecommerce?: EcommerceOverlay | null;
}) {
  return (
    <div>
      <h2 className="page-title">
        {CHANNEL_LABELS[report.channel] ?? report.channel}
      </h2>
      <p className="page-lede">
        {report.kpis.length === 0
          ? 'No KPIs for this channel yet. Import data to see them.'
          : 'KPIs first. Diagnostics below are supporting detail only.'}
      </p>
      <div className="kpi-grid">
        {report.kpis.map((kpi) => (
          <KpiCard
            key={kpi.key}
            kpi={kpi}
            dateRange={dateRange}
            workspaceId={workspaceId}
          />
        ))}
      </div>
      {report.diagnostics.length > 0 && (
        <section className="card" aria-label="Diagnostics">
          <h2>Diagnostics (supporting detail only)</h2>
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {report.diagnostics.map((diagnostic) => (
                <tr key={diagnostic.key}>
                  <td>{diagnostic.label} (diagnostic)</td>
                  <td>
                    {formatKpiDisplay(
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
      )}
      {ecommerce !== null && ecommerce !== undefined && (
        <section className="card" aria-label="E-commerce overlay">
          <h2>E-commerce overlay</h2>
          <div className="kpi-grid">
            {ecommerce.kpis.map((kpi) => (
              <KpiCard
                key={kpi.key}
                kpi={kpi}
                dateRange={dateRange}
                workspaceId={workspaceId}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
