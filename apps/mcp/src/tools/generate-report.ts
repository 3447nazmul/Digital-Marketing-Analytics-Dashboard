/**
 * generate_report — immutable report snapshot, optionally rendered to PDF
 * (plan section 5.1).
 *
 * Delegates to P6's `generateReportSnapshot` and, for `format: "pdf"`, to
 * `renderReportPdf`. The snapshot itself is never modified after creation;
 * only `pdf_path` is recorded on the row. `pdf_path` appears in the output
 * only when a PDF was actually rendered — JSON-format reports never
 * claim one.
 *
 * AI summary (R21): when `include_ai_summary` is set, the summary comes
 * from P5's `generateWeeklySummary` with the injected Gemini client. The
 * `ai_status` in the output is derived, never invented: `generated` only
 * when summary text was actually stored, `fallback_no_quota` when an AI
 * summary was requested but none was produced, `skipped` otherwise
 * (P6's rule). This tool creates a draft/report artifact only (R18) —
 * it never emails anyone; sending is the caller's explicit decision.
 */
import {
  generateReportSnapshot,
  generateWeeklySummary,
  renderReportPdf,
  reportCreateSchema,
  requireWorkspaceScope,
  type AiStatus,
  type DataMode,
  type ReportCreate,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export interface GenerateReportOutput {
  report_id: string;
  workspace_id: string;
  data_mode: DataMode;
  ai_status: AiStatus;
  pdf_path?: string;
  snapshot_summary: {
    title: string;
    workspace_name: string;
    period_start: string;
    period_end: string;
    kpi_count: number;
    channel_count: number;
    daily_rows: number;
  };
}

export async function executeGenerateReport(
  ctx: McpContext,
  input: ReportCreate,
): Promise<GenerateReportOutput> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);

  let aiSummary: string | null = null;
  if (input.include_ai_summary === true) {
    const summary = await generateWeeklySummary(
      ctx.db,
      input.workspace_id,
      input.period_start,
      input.period_end,
      { gemini: ctx.gemini, actorId: ctx.actorId },
    );
    // Honesty (R21): P6 marks ANY supplied summary text as 'generated'.
    // A deterministic fallback summary is real text but NOT AI output,
    // so it must not be stored as one — pass null and let P6 derive
    // 'fallback_no_quota' instead.
    aiSummary = summary.ai_status === 'generated' ? summary.summary : null;
  }

  const generated = generateReportSnapshot(
    ctx.db,
    input.workspace_id,
    input.period_start,
    input.period_end,
    input.include_ai_summary === true,
    { aiSummary, createdBy: 'user', actorId: ctx.actorId },
  );

  let pdfPath: string | undefined;
  if (input.format === 'pdf') {
    const rendered = await renderReportPdf(ctx.db, generated.id, {
      browserFactory: ctx.browserFactory,
      pdfDir: ctx.pdfDir,
      actorId: ctx.actorId,
    });
    pdfPath = rendered.pdfPath;
  }

  const snapshot = generated.snapshot;
  return {
    report_id: generated.id,
    workspace_id: input.workspace_id,
    data_mode: scope.dataMode,
    ai_status: generated.aiStatus,
    ...(pdfPath !== undefined ? { pdf_path: pdfPath } : {}),
    snapshot_summary: {
      title: snapshot.title,
      workspace_name: snapshot.workspace.name,
      period_start: snapshot.period_start,
      period_end: snapshot.period_end,
      kpi_count: snapshot.overview.kpis.length,
      channel_count: Object.keys(snapshot.channels).length,
      daily_rows: snapshot.daily.length,
    },
  };
}

export const generateReportTool: ToolDefinition<
  ReportCreate,
  GenerateReportOutput
> = {
  name: 'generate_report',
  requiredScope: 'reports:write',
  description:
    'Generate an immutable branded report snapshot for a workspace and period, optionally rendered to PDF. Draft/report only: never sends email. AI summary degrades honestly to fallback_no_quota when unavailable.',
  parser: reportCreateSchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      period_start: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      period_end: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      format: { type: 'string', enum: ['json', 'pdf'] },
      include_ai_summary: { type: 'boolean' },
    },
    required: ['workspace_id', 'period_start', 'period_end', 'format'],
    additionalProperties: false,
  },
  execute: executeGenerateReport,
};
