/**
 * Dashboard route-group layout (P8): every owner-facing page renders
 * inside the AppShell. The print route and the client portal live
 * outside this group on purpose (no owner navigation there).
 */
import AppShell from '../../components/layout/AppShell';

export const dynamic = 'force-dynamic';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AppShell>{children}</AppShell>;
}
