/**
 * Print route — /reports/[id]/print (P6).
 *
 * VERIFIED 2026-11-29 (Chief): compiles inside the real Next.js app
 * (`next build` green, web `tsc --noEmit` 0 errors). Written against
 * the Neon plan (§2) and the frozen @dmad/core API (getDb, getReportRow,
 * parseReportSnapshot).
 *
 * Server component: reads the stored, immutable snapshot directly from
 * the database and renders the branded view. A missing report is a 404;
 * a corrupt stored snapshot is a server error (it must never render as
 * if it were real numbers). Always dynamic: report data must be fresh,
 * never a stale static render.
 */
import { notFound } from 'next/navigation';
import { getReportRow, parseReportSnapshot } from '@dmad/core';
import BrandedReportView from '../../../../components/reports/BrandedReportView';
import { ensureDb } from '../../../workspace-data';

export const dynamic = 'force-dynamic';

interface ReportPrintPageProps {
  params: Promise<{ id: string }>;
}

export default async function ReportPrintPage({
  params,
}: ReportPrintPageProps) {
  const { id } = await params;
  const row = getReportRow(ensureDb(), id);
  if (row === null) {
    notFound();
  }
  const snapshot = parseReportSnapshot(row.snapshotJson, id);
  return (
    <main>
      <style>{`@page { size: A4; margin: 16mm 12mm; }`}</style>
      <BrandedReportView snapshot={snapshot} />
    </main>
  );
}
