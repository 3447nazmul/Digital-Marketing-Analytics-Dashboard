/**
 * Activity page (P8, R17): the append-only log of everything that
 * happened in the workspace — imports, goal checks, AI drafts,
 * decisions. Filter by actor type; nothing here can be edited.
 */
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import { loadPageContext, type SearchParams } from '../../page-context';
import { ensureDb, readActivity } from '../../workspace-data';

export const dynamic = 'force-dynamic';

const ACTOR_FILTERS = [
  'all',
  'user',
  'autonomous_worker',
  'mcp_agent',
  'api_client',
] as const;

type ActorFilter = (typeof ACTOR_FILTERS)[number];

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const ctx = loadPageContext(params);
  if (ctx === null) {
    return <NoWorkspace />;
  }
  const db = ensureDb();
  const { workspace, dataMode, theme } = ctx;
  const requestedActor = Array.isArray(params.actor)
    ? params.actor[0]
    : params.actor;
  const actorFilter: ActorFilter =
    requestedActor !== undefined &&
    (ACTOR_FILTERS as readonly string[]).includes(requestedActor)
      ? (requestedActor as ActorFilter)
      : 'all';
  const entries = readActivity(
    db,
    workspace.id,
    200,
    actorFilter === 'all' ? undefined : actorFilter,
  );

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Activity — {workspace.name}</h1>
      <p className="page-lede">
        Append-only record of imports, goal checks, AI drafts, and
        decisions. Entries cannot be edited or deleted.
      </p>
      <DemoBadge dataMode={dataMode} />
      <form action="/activity" method="get" className="card">
        <input type="hidden" name="workspace" value={workspace.id} />
        <div className="field">
          <label htmlFor="activity-actor">Actor type</label>
          <select id="activity-actor" name="actor" defaultValue={actorFilter}>
            {ACTOR_FILTERS.map((actor) => (
              <option key={actor} value={actor}>
                {actor === 'all' ? 'All actor types' : actor}
              </option>
            ))}
          </select>
        </div>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>
      <section className="card" aria-label="Activity log">
        {entries.length === 0 ? (
          <p>No activity recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Actor</th>
                <th>Type</th>
                <th>Action</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.createdAt}</td>
                  <td>{entry.actorId}</td>
                  <td>{entry.actorType}</td>
                  <td>{entry.action}</td>
                  <td>{entry.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
