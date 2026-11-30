/**
 * Onboarding (P8, R2). Three steps only: add data, business & goals,
 * ready. The step comes from the URL so a refresh keeps the place.
 */
import { getOverviewKpis } from '@dmad/core';
import ThreeStepWizard from '../../../components/onboarding/ThreeStepWizard';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import { ensureDb, resolveWorkspace } from '../../workspace-data';
import type { SearchParams } from '../../page-context';

export const dynamic = 'force-dynamic';

function parseStep(value: string | string[] | undefined): 1 | 2 | 3 {
  const first = Array.isArray(value) ? value[0] : value;
  if (first === '2') return 2;
  if (first === '3') return 3;
  return 1;
}

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const step = parseStep(params.step);
  const db = ensureDb();
  const requested = Array.isArray(params.workspace)
    ? params.workspace[0]
    : params.workspace;
  const { workspace } = resolveWorkspace(db, requested);

  let kpiOptions: { key: string; label: string }[] = [];
  if (workspace !== null) {
    const overview = getOverviewKpis(db, workspace.id, {
      start_date: '2026-01-01',
      end_date: '2026-01-31',
    });
    kpiOptions = overview.kpis.map((kpi) => ({
      key: kpi.key,
      label: kpi.label,
    }));
  }

  return (
    <div>
      <h1 className="page-title">Get set up in three steps</h1>
      <ThreeStepWizard
        step={step}
        workspaceId={workspace?.id ?? null}
        workspaceName={workspace?.name ?? null}
        kpiOptions={kpiOptions}
      />
      {workspace === null && step > 1 && <NoWorkspace />}
    </div>
  );
}
