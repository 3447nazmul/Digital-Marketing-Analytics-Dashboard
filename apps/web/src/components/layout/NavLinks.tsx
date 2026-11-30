'use client';

/**
 * Dashboard navigation (P8): section links plus the workspace
 * switcher. Every link preserves the current ?workspace= param (and
 * date range when present) so switching sections never silently
 * changes the workspace being viewed (R6: no cross-workspace mixing
 * by navigation accident).
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CHANNEL_LABELS, CHANNEL_ORDER } from '../kpi/kpi-format';

interface WorkspaceOption {
  id: string;
  name: string;
  slug: string;
  isDemo: number;
}

const SECTIONS: Array<{ href: string; label: string }> = [
  { href: '/', label: 'Overview' },
  { href: '/data', label: 'Data' },
  { href: '/goals', label: 'Goals & Alerts' },
  { href: '/ai', label: 'AI & Recommendations' },
  { href: '/reports', label: 'Reports' },
  { href: '/activity', label: 'Activity' },
  { href: '/settings', label: 'Settings' },
];

export default function NavLinks({
  workspaces,
}: {
  workspaces: WorkspaceOption[];
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();

  const workspaceParam = searchParams.get('workspace');
  const currentId =
    workspaceParam !== null &&
    workspaces.some((row) => row.id === workspaceParam)
      ? workspaceParam
      : (workspaces[0]?.id ?? null);

  function hrefFor(path: string): string {
    const params = new URLSearchParams(searchParams.toString());
    if (currentId !== null) {
      params.set('workspace', currentId);
    }
    const query = params.toString();
    return query === '' ? path : `${path}?${query}`;
  }

  function switchWorkspace(nextId: string): void {
    const params = new URLSearchParams(searchParams.toString());
    params.set('workspace', nextId);
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <nav className="shell-nav" aria-label="Main">
      <div className="nav-sections">
        {SECTIONS.map((section) => {
          const active =
            section.href === '/'
              ? pathname === '/'
              : pathname === section.href ||
                pathname.startsWith(`${section.href}/`);
          return (
            <a
              key={section.href}
              href={hrefFor(section.href)}
              aria-current={active ? 'page' : undefined}
              className={active ? 'nav-link nav-link-active' : 'nav-link'}
            >
              {section.label}
            </a>
          );
        })}
      </div>
      <details className="nav-channels">
        <summary>Channels</summary>
        <div className="nav-channel-list">
          {CHANNEL_ORDER.map((channel) => (
            <a
              key={channel}
              href={hrefFor(`/channels/${channel}`)}
              className="nav-link"
            >
              {CHANNEL_LABELS[channel]}
            </a>
          ))}
        </div>
      </details>
      <div className="nav-workspace">
        <label htmlFor="workspace-switcher">Workspace</label>
        {workspaces.length === 0 ? (
          <p className="nav-empty">
            No workspace yet.{' '}
            <a href="/onboarding">Add your first workspace</a>.
          </p>
        ) : (
          <select
            id="workspace-switcher"
            value={currentId ?? ''}
            onChange={(event) => switchWorkspace(event.target.value)}
          >
            {workspaces.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
                {row.isDemo === 1 ? ' (demo)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>
    </nav>
  );
}
