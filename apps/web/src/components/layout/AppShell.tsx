/**
 * Dashboard shell (P8): sidebar navigation + workspace switcher.
 * Server component: reads the workspace list; the interactive nav
 * (which preserves the ?workspace= param) is the client NavLinks.
 */
import { Suspense } from 'react';
import { ensureDb, listWorkspaces } from '../../app/workspace-data';
import NavLinks from './NavLinks';

export default async function AppShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const db = ensureDb();
  const workspaces = listWorkspaces(db).map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    isDemo: row.isDemo,
  }));

  return (
    <div className="shell">
      <header className="shell-header">
        <p className="shell-brand">Marketing Analytics Dashboard</p>
        <p className="shell-tagline">
          Local-first. Your numbers, with sources attached.
        </p>
      </header>
      <Suspense
        fallback={
          <nav className="shell-nav" aria-label="Main">
            <span>Loading navigation…</span>
          </nav>
        }
      >
        <NavLinks workspaces={workspaces} />
      </Suspense>
      <main className="shell-main">{children}</main>
      <footer className="shell-footer">
        <p>
          Free, local-first dashboard. Demo data is always labelled. Nothing
          here spends money, edits campaigns, or messages clients without
          your explicit approval.
        </p>
      </footer>
    </div>
  );
}
