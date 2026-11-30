/**
 * Goals page (P8, R12/R27): goal creation, "check goals now", the
 * goal list, and open alerts with acknowledge/resolve. Alert rows
 * carry anchors so a breaching KPI card links straight here.
 */
import { getOverviewKpis } from '@dmad/core';
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import GoalForm from '../../../components/goals/GoalForm';
import CheckGoalsButton from '../../../components/goals/CheckGoalsButton';
import { CHANNEL_LABELS } from '../../../components/kpi/kpi-format';
import { acknowledgeAlertAction, resolveAlertAction } from '../../actions';
import { workspaceHref } from '../../helpers';
import { loadPageContext, type SearchParams } from '../../page-context';
import {
  ensureDb,
  readAlerts,
  readGoals,
} from '../../workspace-data';

export const dynamic = 'force-dynamic';

export default async function GoalsPage({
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
  const goals = readGoals(db, workspace.id);
  const alerts = readAlerts(db, workspace.id);

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Goals &amp; alerts — {workspace.name}</h1>
      <p className="page-lede">
        Goals are checked on the range {range.start_date} to{' '}
        {range.end_date}. A breach creates exactly one alert; it stays
        open until you acknowledge or resolve it.
      </p>
      <DemoBadge dataMode={dataMode} />
      <GoalForm
        workspaceId={workspace.id}
        kpiOptions={overview.kpis.map((kpi) => ({
          key: kpi.key,
          label: kpi.label,
        }))}
      />
      <CheckGoalsButton
        workspaceId={workspace.id}
        startDate={range.start_date}
        endDate={range.end_date}
      />
      <section className="card" aria-label="Goals">
        <h2>Goals</h2>
        {goals.length === 0 ? (
          <p>No goals yet. Create one above, or use onboarding step 2.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>KPI</th>
                <th>Channel</th>
                <th>Must stay</th>
                <th>Target</th>
                <th>Period</th>
              </tr>
            </thead>
            <tbody>
              {goals.map((goal) => (
                <tr key={goal.id}>
                  <td>{goal.kpiKey}</td>
                  <td>
                    {goal.channel === null
                      ? 'All channels'
                      : (CHANNEL_LABELS[goal.channel] ?? goal.channel)}
                  </td>
                  <td>{goal.operator === 'lte' ? 'At or below (≤)' : 'At or above (≥)'}</td>
                  <td>{goal.targetValue}</td>
                  <td>{goal.period}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" aria-label="Alerts">
        <h2>Alerts</h2>
        {alerts.length === 0 ? (
          <p>No alerts for this workspace.</p>
        ) : (
          alerts.map((alert) => (
            <article key={alert.id} className="alert-row" id={`alert-${alert.id}`}>
              <h3>
                {alert.severity.toUpperCase()}: {alert.title}
              </h3>
              <p>{alert.explanation}</p>
              <p className="hint">
                {alert.type} · {alert.kpi_key}
                {alert.channel !== null &&
                  ` · ${CHANNEL_LABELS[alert.channel] ?? alert.channel}`}{' '}
                · {alert.date_range_start} to {alert.date_range_end}
                {alert.observed_value !== null &&
                  ` · observed ${alert.observed_value}`}
                {alert.expected_value !== null &&
                  ` · expected ${alert.expected_value}`}{' '}
                · {alert.created_at} · {alert.status}
              </p>
              {alert.status === 'open' && (
                <div>
                  <form
                    action={acknowledgeAlertAction.bind(
                      null,
                      alert.id,
                      workspace.id,
                    )}
                    style={{ display: 'inline' }}
                  >
                    <button className="btn btn-secondary" type="submit">
                      Acknowledge
                    </button>
                  </form>{' '}
                  <form
                    action={resolveAlertAction.bind(null, alert.id, workspace.id)}
                    style={{ display: 'inline' }}
                  >
                    <button className="btn" type="submit">
                      Resolve
                    </button>
                  </form>
                </div>
              )}
            </article>
          ))
        )}
      </section>
      <p>
        <a href={workspaceHref('/ai', workspace.id)}>See AI insights →</a>
      </p>
    </div>
  );
}
