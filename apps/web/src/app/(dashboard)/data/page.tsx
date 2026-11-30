/**
 * Data page (P8): CSV upload with column hints, manual entry, the
 * import history, and the connected-source list (P11 scaffolds
 * report "not connected" until a phase-2 OAuth app exists).
 */
import { CHANNEL_COLUMN_SPECS, KNOWN_METRICS } from '@dmad/core';
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import UploadForm, {
  type ColumnHint,
} from '../../../components/data/UploadForm';
import ManualEntryForm from '../../../components/data/ManualEntryForm';
import { seedDemoAction } from '../../actions';
import { CHANNEL_LABELS } from '../../../components/kpi/kpi-format';
import { loadPageContext, type SearchParams } from '../../page-context';
import {
  ensureDb,
  readDataSources,
  readImportBatches,
} from '../../workspace-data';
import { todayIso } from '../../helpers';

export const dynamic = 'force-dynamic';

function columnHints(): Record<string, ColumnHint[]> {
  const hints: Record<string, ColumnHint[]> = {};
  for (const [channel, spec] of Object.entries(CHANNEL_COLUMN_SPECS)) {
    hints[channel] = spec.metrics.map((metric) => ({
      column: metric.name,
      metric: metric.metricName,
      unit: metric.unit,
    }));
  }
  return hints;
}

export default async function DataPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const ctx = loadPageContext(await searchParams);
  if (ctx === null) {
    return <NoWorkspace />;
  }
  const db = ensureDb();
  const { workspace, dataMode, theme } = ctx;
  const batches = readImportBatches(db, workspace.id);
  const sources = readDataSources(db, workspace.id);
  const channelBySource = new Map(
    sources.map((source) => [source.id, source.channel] as const),
  );

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Data — {workspace.name}</h1>
      <p className="page-lede">
        Import channel CSVs, or add figures by hand. Every import is
        recorded with its source and date range.
      </p>
      <DemoBadge dataMode={dataMode} />
      <UploadForm workspaceId={workspace.id} columnHints={columnHints()} />
      <ManualEntryForm
        workspaceId={workspace.id}
        metricNames={[...KNOWN_METRICS.keys()]}
        defaultDate={todayIso()}
      />
      <section className="card" aria-label="Demo data">
        <h2>Demo workspace</h2>
        <p>
          Loads 90 days of labelled sample figures for a fictional
          bakery. Demo data never mixes with real workspaces.
        </p>
        <form action={seedDemoAction}>
          <button className="btn btn-secondary" type="submit">
            Load the demo workspace
          </button>
        </form>
      </section>
      <section className="card" aria-label="Import history">
        <h2>Import history</h2>
        {batches.length === 0 ? (
          <p>No imports yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>File</th>
                <th>Channel</th>
                <th>Rows</th>
                <th>Date range</th>
                <th>Imported</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((batch) => {
                const channel = channelBySource.get(batch.sourceId);
                return (
                  <tr key={batch.id}>
                    <td>{batch.filename ?? 'Manual entry'}</td>
                    <td>
                      {channel === undefined
                        ? '—'
                        : (CHANNEL_LABELS[channel] ?? channel)}
                    </td>
                    <td>{batch.rowCount ?? '—'}</td>
                    <td>
                      {batch.dateMin ?? '—'} to {batch.dateMax ?? '—'}
                    </td>
                    <td>{batch.importedAt}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" aria-label="Connected sources">
        <h2>Connected sources</h2>
        {sources.length === 0 ? (
          <p>
            No sources connected. Live connectors arrive in phase 2;
            until then, CSV upload and manual entry are the data paths.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Channel</th>
                <th>Source</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((source) => (
                <tr key={source.id}>
                  <td>{CHANNEL_LABELS[source.channel] ?? source.channel}</td>
                  <td>{source.label ?? source.sourceType}</td>
                  <td>{source.status ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
