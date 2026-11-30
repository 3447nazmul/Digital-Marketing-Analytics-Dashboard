/**
 * AI page (P8, R19–R23): the weekly summary, anomaly list, Q&A bar,
 * and the approval queue. AI text is always labelled with its
 * status; fallbacks say so. Nothing here executes anything.
 */
import { detectAnomalies, generateWeeklySummary } from '@dmad/core';
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import AskBar from '../../../components/ai/AskBar';
import ApprovalQueue from '../../../components/ai/ApprovalQueue';
import DraftRecommendationsButton from '../../../components/ai/DraftRecommendationsButton';
import { formatGroundedValue } from '../../../components/kpi/kpi-format';
import { addDays } from '../../helpers';
import { loadPageContext, type SearchParams } from '../../page-context';
import {
  ensureDb,
  readRecommendations,
} from '../../workspace-data';

export const dynamic = 'force-dynamic';

export default async function AiPage({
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
  const summary = await generateWeeklySummary(
    db,
    workspace.id,
    addDays(range.end_date, -6),
    range.end_date,
  );
  const anomalyReport = detectAnomalies(db, workspace.id, {
    endDate: range.end_date,
  });
  const anomalies = anomalyReport.anomalies;
  const recommendations = readRecommendations(db, workspace.id);

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">AI insights — {workspace.name}</h1>
      <p className="page-lede">
        Summaries and suggestions grounded in this workspace&apos;s own
        numbers. AI status: {summary.ai_status}. Recommendations are
        drafts — approval executes nothing.
      </p>
      <DemoBadge dataMode={dataMode} />
      <section className="card" aria-label="Weekly summary">
        <h2>Weekly summary</h2>
        <p>{summary.summary}</p>
        {summary.grounded_metrics.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Figure</th>
                <th>Value</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {summary.grounded_metrics.map((metric) => (
                <tr key={metric.key}>
                  <td>{metric.key}</td>
                  <td>
                    {formatGroundedValue(
                      metric.key,
                      metric.value,
                      workspace.currency,
                    )}
                  </td>
                  <td>{metric.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" aria-label="Anomalies">
        <h2>Anomalies</h2>
        {anomalies.length === 0 ? (
          <p>
            No unusual spikes or dips found for the period ending{' '}
            {range.end_date}.
          </p>
        ) : (
          anomalies.map((anomaly) => (
            <article key={anomaly.id} className="alert-row">
              <h3>
                {anomaly.severity.toUpperCase()}: {anomaly.kpi_key} on{' '}
                {anomaly.date}
              </h3>
              <p>{anomaly.plain_explanation}</p>
              <p className="hint">
                {anomaly.channel} · z-score {anomaly.z_score.toFixed(2)} ·
                baseline median {anomaly.baseline_median} vs observed{' '}
                {anomaly.observed_value}
              </p>
            </article>
          ))
        )}
      </section>
      <AskBar workspaceId={workspace.id} range={range} currency={workspace.currency} />
      <DraftRecommendationsButton
        workspaceId={workspace.id}
        startDate={range.start_date}
        endDate={range.end_date}
      />
      <ApprovalQueue
        recommendations={recommendations}
        workspaceId={workspace.id}
      />
    </div>
  );
}
