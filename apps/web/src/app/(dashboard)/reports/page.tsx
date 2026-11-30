/**
 * Reports page (P8): generate a report, list generated reports with
 * their AI status, open the print view, or render a PDF. The PDF
 * button reports honestly when the Chromium browser is not
 * downloaded yet (owner approval pending).
 */
import { parseReportSnapshot } from '@dmad/core';
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import ReportForm from '../../../components/reports/ReportForm';
import RenderPdfButton from '../../../components/reports/RenderPdfButton';
import { workspaceHref } from '../../helpers';
import { loadPageContext, type SearchParams } from '../../page-context';
import { ensureDb, readReports } from '../../workspace-data';

export const dynamic = 'force-dynamic';

export default async function ReportsPage({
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
  const reports = readReports(db, workspace.id);
  const aiStatuses = new Map(
    reports.map((report) => {
      try {
        return [report.id, parseReportSnapshot(report.snapshotJson, report.id).ai_status] as const;
      } catch {
        return [report.id, 'unknown'] as const;
      }
    }),
  );

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Reports — {workspace.name}</h1>
      <p className="page-lede">
        Reports freeze the numbers for a period, with the sources they
        came from. The AI summary is included only when it was genuinely
        generated.
      </p>
      <DemoBadge dataMode={dataMode} />
      <ReportForm
        workspaceId={workspace.id}
        defaultStart={range.start_date}
        defaultEnd={range.end_date}
      />
      <section className="card" aria-label="Generated reports">
        <h2>Generated reports</h2>
        {reports.length === 0 ? (
          <p>No reports yet. Generate one above.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Period</th>
                <th>AI summary</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((report) => (
                <tr key={report.id}>
                  <td>
                    {report.periodStart} to {report.periodEnd}
                  </td>
                  <td>{aiStatuses.get(report.id) ?? 'unknown'}</td>
                  <td>{report.createdAt}</td>
                  <td>
                    <a
                      href={workspaceHref(
                        `/reports/${report.id}/print`,
                        workspace.id,
                      )}
                    >
                      Print view
                    </a>{' '}
                    <RenderPdfButton
                      reportId={report.id}
                      workspaceId={workspace.id}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
