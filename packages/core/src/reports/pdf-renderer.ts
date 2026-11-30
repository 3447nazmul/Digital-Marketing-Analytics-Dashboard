/**
 * Branded PDF renderer (plan sections 2 and 4, P6).
 *
 * The Chromium dependency is injected: renderReportPdf accepts a browser
 * factory, and the default factory dynamically imports 'playwright' and
 * throws a clear, catchable PdfDependencyMissingError when the module
 * is absent. The dynamic import goes through a `string`-typed specifier
 * on purpose: a literal import would fail the package typecheck while
 * playwright is uninstalled.
 *
 * Two render modes:
 * - HTML mode (default): the standalone print HTML built from the stored
 *   snapshot is handed to the browser via setContent. Works with no web
 *   server running, which is the state of the repo in this wave.
 * - URL mode: when printUrlBase is supplied, the browser navigates to
 *   /reports/<id>/print (the P6 print route, verified by P7/P8 wiring).
 *   Prefer URL mode in production so the PDF matches the screen exactly.
 *
 * Only reports.pdf_path is ever updated here. The stored snapshot is
 * immutable: rendering must never rewrite snapshot_json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import { reports } from '../db/schema';
import { readReportRow, type ReportSnapshot } from './builder';
import { escapeHtml, formatReportValue, sanitizeHex } from './format';

/** The playwright module is absent, so no real Chromium render is possible. */
export class PdfDependencyMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfDependencyMissingError';
  }
}

/** The browser factory returned bytes that are not a PDF document. */
export class InvalidPdfError extends Error {
  readonly reportId: string;

  constructor(reportId: string, reason: string) {
    super(`rendered output for report ${reportId} is not a valid PDF: ${reason}`);
    this.name = 'InvalidPdfError';
    this.reportId = reportId;
  }
}

/** One render job: either standalone HTML or a print-route URL. */
export interface PdfRenderJob {
  html?: string;
  url?: string;
}

/** Injected headless-browser factory (real: Playwright Chromium). */
export type PdfBrowserFactory = (job: PdfRenderJob) => Promise<Uint8Array>;

/** Minimal structural view of the Playwright objects this module uses. */
interface PdfPage {
  setContent(html: string, options?: { waitUntil?: string }): Promise<void>;
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>;
  pdf(options?: Record<string, unknown>): Promise<Uint8Array>;
}

interface PdfBrowser {
  newPage(): Promise<PdfPage>;
  close(): Promise<void>;
}

interface ChromiumLauncher {
  launch(options?: Record<string, unknown>): Promise<PdfBrowser>;
}

/**
 * Default factory: launch headless Chromium via a dynamic playwright
 * import. Throws PdfDependencyMissingError when playwright is absent
 * instead of failing with an unhandled module-resolution error.
 */
async function defaultBrowserFactory(job: PdfRenderJob): Promise<Uint8Array> {
  let chromium: ChromiumLauncher;
  try {
    const specifier: string = 'playwright';
    const mod = (await import(specifier)) as unknown as {
      chromium?: ChromiumLauncher;
    };
    if (mod.chromium === undefined) {
      throw new Error('playwright module has no chromium export');
    }
    chromium = mod.chromium;
  } catch (error) {
    if (error instanceof PdfDependencyMissingError) {
      throw error;
    }
    throw new PdfDependencyMissingError(
      'playwright is not installed; install it (see REQUIRED-DEPS in the P6 build notes) before rendering real PDFs',
    );
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    if (job.html !== undefined) {
      await page.setContent(job.html, { waitUntil: 'load' });
    } else if (job.url !== undefined) {
      await page.goto(job.url, { waitUntil: 'networkidle' });
    } else {
      throw new Error('pdf render job requires html or url');
    }
    return await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '16mm', bottom: '16mm', left: '12mm', right: '12mm' },
    });
  } finally {
    await browser.close();
  }
}

/** First five bytes of every PDF file: "%PDF-". */
const PDF_HEADER_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

/** Throw InvalidPdfError unless the bytes start with the %PDF- header. */
function assertPdfHeader(bytes: Uint8Array, reportId: string): void {
  if (
    bytes.length < PDF_HEADER_BYTES.length ||
    !PDF_HEADER_BYTES.every((expected, i) => bytes[i] === expected)
  ) {
    throw new InvalidPdfError(
      reportId,
      `expected ${PDF_HEADER_BYTES.length}-byte %PDF- header, got ${bytes.length} bytes`,
    );
  }
}

/**
 * Build the standalone print HTML for a snapshot. Pure function: no I/O,
 * no browser, safe to unit test. Every interpolated value is HTML-escaped.
 * The React print view (BrandedReportView.tsx) renders the same content
 * with charts; this HTML carries the same numbers as a trend table so a
 * server-less render stays complete and honest.
 */
export function buildReportPrintHtml(snapshot: ReportSnapshot): string {
  const primary = sanitizeHex(snapshot.workspace.brand_primary_hex, '#E85D00');
  const accent = sanitizeHex(snapshot.workspace.brand_accent_hex, '#0F2A43');
  const currency = snapshot.workspace.currency;
  const demoBanner =
    snapshot.data_mode === 'demo'
      ? '<p class="demo-banner">SAMPLE DEMO DATA — Sample figures only, not real business results.</p>'
      : '';
  const logo =
    snapshot.workspace.brand_logo_url !== null
      ? `<img class="logo" src="${escapeHtml(snapshot.workspace.brand_logo_url)}" alt="" />`
      : '';

  const kpiCards = snapshot.overview.kpis
    .map((kpi) => {
      const value = formatReportValue(kpi.value, kpi.unit, {
        key: kpi.key,
        currency: kpi.currency ?? currency,
      });
      const delta =
        kpi.delta_pct === null
          ? 'No previous-period comparison'
          : `${kpi.delta_pct >= 0 ? '+' : ''}${kpi.delta_pct.toFixed(1)}% vs previous period`;
      const provenance = `Sources: ${escapeHtml(kpi.source_labels.join(', ') || 'none')}`;
      return (
        `<section class="kpi-card"><h3>${escapeHtml(kpi.label)}</h3>` +
        `<p class="kpi-value">${escapeHtml(value)}</p>` +
        `<p class="kpi-delta">${escapeHtml(delta)}</p>` +
        `<p class="kpi-prov">${provenance}</p></section>`
      );
    })
    .join('\n');

  const channelSections = (
    Object.entries(snapshot.channels) as Array<
      [string, (typeof snapshot.channels)['ga4']]
    >
  )
    .map(([channel, report]) => {
      const kpiRows = report.kpis
        .map(
          (kpi) =>
            `<tr><td>${escapeHtml(kpi.label)}</td><td>${escapeHtml(formatReportValue(kpi.value, kpi.unit, { key: kpi.key, currency: kpi.currency ?? currency }))}</td></tr>`,
        )
        .join('\n');
      const diagnosticRows = report.diagnostics
        .map(
          (diagnostic) =>
            `<tr><td>${escapeHtml(diagnostic.label)} (diagnostic)</td><td>${escapeHtml(formatReportValue(diagnostic.value, diagnostic.unit, { key: diagnostic.key, currency }))}</td></tr>`,
        )
        .join('\n');
      return (
        `<section class="channel"><h2>${escapeHtml(channel)}</h2>` +
        `<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>${kpiRows}${diagnosticRows}</tbody></table></section>`
      );
    })
    .join('\n');

  const dailyRows = snapshot.daily
    .map(
      (day) =>
        `<tr><td>${escapeHtml(day.date)}</td>` +
        `<td>${day.has_data ? escapeHtml(formatReportValue(day.spend_cents, 'currency_cents', { key: 'cpl', currency })) : '—'}</td>` +
        `<td>${day.has_data ? String(day.leads) : '—'}</td>` +
        `<td>${day.cpl_cents === null ? 'No data yet' : escapeHtml(formatReportValue(day.cpl_cents, 'currency_cents', { key: 'cpl', currency }))}</td></tr>`,
    )
    .join('\n');

  const revenueRows = snapshot.revenue_by_source.sources
    .map(
      (source) =>
        `<tr><td>${escapeHtml(source.source)}</td>` +
        `<td>${escapeHtml(formatReportValue(source.revenue_cents, 'currency_cents', { key: 'revenue_by_source', currency }))}</td>` +
        `<td>${source.customers}</td></tr>`,
    )
    .join('\n');

  const ecommerceRows = snapshot.ecommerce_kpis
    .map(
      (kpi) =>
        `<tr><td>${escapeHtml(kpi.label)}</td><td>${escapeHtml(formatReportValue(kpi.value, kpi.unit, { key: kpi.key, currency: kpi.currency ?? currency }))}</td></tr>`,
    )
    .join('\n');

  const pacingLine =
    snapshot.pacing === null
      ? '<p>No monthly budget is set, so spend pacing is not available.</p>'
      : `<p>Budget ${escapeHtml(formatReportValue(snapshot.pacing.budget_cents, 'currency_cents', { key: 'spend_vs_budget_pacing', currency }))}, ` +
        `spent ${escapeHtml(formatReportValue(snapshot.pacing.spent_cents, 'currency_cents', { key: 'spend_vs_budget_pacing', currency }))} ` +
        `(${snapshot.pacing.pacing_ratio === null ? 'no pacing ratio' : `${(snapshot.pacing.pacing_ratio * 100).toFixed(1)}% of budget`}).</p>`;

  const aiSection =
    snapshot.ai_summary !== null
      ? `<section class="ai"><h2>Summary</h2><p>${escapeHtml(snapshot.ai_summary)}</p></section>`
      : snapshot.ai_status === 'fallback_no_quota'
        ? '<section class="ai"><h2>Summary</h2><p>An AI summary was requested but is unavailable (no key or quota exhausted). The figures in this report are complete without it.</p></section>'
        : '';

  const allBatchIds = [
    ...new Set(
      snapshot.overview.kpis.flatMap((kpi) => kpi.batch_ids),
    ),
  ];
  const allSourceLabels = [
    ...new Set(
      snapshot.overview.kpis.flatMap((kpi) => kpi.source_labels),
    ),
  ];

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
    `<title>${escapeHtml(snapshot.title)}</title>` +
    `<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#16130e;margin:0;padding:24px;}` +
    `header{background:${primary};color:#fff;padding:20px;border-radius:8px;}` +
    `header h1{margin:0 0 4px;font-size:22px;}header p{margin:2px 0;}` +
    `.demo-banner{background:#fef3c7;border:1px solid #f59e0b;padding:10px;border-radius:6px;font-weight:700;}` +
    `.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:16px 0;}` +
    `.kpi-card{border:1px solid #e5e0d5;border-top:4px solid ${accent};border-radius:8px;padding:12px;}` +
    `.kpi-card h3{margin:0 0 6px;font-size:13px;font-weight:600;}` +
    `.kpi-value{margin:0;font-size:22px;font-weight:700;}` +
    `.kpi-delta,.kpi-prov{margin:4px 0 0;font-size:12px;color:#57534e;}` +
    `table{border-collapse:collapse;width:100%;margin:8px 0 20px;}th,td{border:1px solid #e5e0d5;padding:6px 8px;text-align:left;font-size:13px;}` +
    `th{background:#faf5ee;}h2{font-size:17px;margin:20px 0 6px;color:${accent};}` +
    `.logo{max-height:48px;}footer{margin-top:24px;font-size:12px;color:#57534e;border-top:1px solid #e5e0d5;padding-top:8px;}</style></head><body>` +
    `<header>${logo}<h1>${escapeHtml(snapshot.title)}</h1>` +
    `<p>${escapeHtml(snapshot.workspace.name)} &middot; ${escapeHtml(snapshot.period_start)} to ${escapeHtml(snapshot.period_end)}</p>` +
    `<p>Currency: ${escapeHtml(currency)} &middot; Timezone: ${escapeHtml(snapshot.workspace.timezone)}</p></header>` +
    demoBanner +
    `<div class="kpi-grid">${kpiCards}</div>` +
    `<section><h2>Daily trend</h2><table><thead><tr><th>Date</th><th>Spend</th><th>Leads</th><th>Cost per lead</th></tr></thead><tbody>${dailyRows}</tbody></table></section>` +
    channelSections +
    `<section><h2>Revenue by source</h2><table><thead><tr><th>Source</th><th>Revenue</th><th>Customers</th></tr></thead><tbody>${revenueRows}</tbody></table></section>` +
    `<section><h2>Spend pacing</h2>${pacingLine}</section>` +
    (ecommerceRows === ''
      ? ''
      : `<section><h2>E-commerce</h2><table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>${ecommerceRows}</tbody></table></section>`) +
    aiSection +
    `<footer><p>Sources: ${escapeHtml(allSourceLabels.join(', ') || 'none')} &middot; Import batches: ${escapeHtml(allBatchIds.join(', ') || 'none')}</p>` +
    `<p>Generated ${escapeHtml(snapshot.generated_at)} &middot; Report ${escapeHtml(snapshot.report_id)}</p></footer>` +
    '</body></html>'
  );
}

export interface RenderReportPdfOptions {
  /** Injected browser factory. Defaults to the Playwright factory. */
  browserFactory?: PdfBrowserFactory;
  /** Directory for the written PDF. Defaults to <cwd>/reports (gitignored). */
  pdfDir?: string;
  /**
   * Base URL of the running web app (e.g. http://localhost:3000). When
   * set, the browser renders the print route instead of standalone HTML.
   */
  printUrlBase?: string;
  actorType?: 'user' | 'autonomous_worker';
  actorId?: string;
}

export interface RenderedReportPdf {
  reportId: string;
  pdfPath: string;
  byteLength: number;
}

/**
 * Render a stored report to a PDF file and record its path on the row.
 * The snapshot itself is never modified. Throws ReportNotFoundError for
 * an unknown id, PdfDependencyMissingError when playwright is absent and
 * no factory was injected, and InvalidPdfError when the browser output
 * fails the %PDF- header check (in which case pdf_path stays unset).
 */
export async function renderReportPdf(
  db: AppDatabase,
  reportId: string,
  options: RenderReportPdfOptions = {},
): Promise<RenderedReportPdf> {
  const { snapshot } = readReportRow(db, reportId);
  const factory = options.browserFactory ?? defaultBrowserFactory;
  const job: PdfRenderJob =
    options.printUrlBase !== undefined
      ? {
          url: `${options.printUrlBase.replace(/\/+$/, '')}/reports/${reportId}/print`,
        }
      : { html: buildReportPrintHtml(snapshot) };
  const bytes = await factory(job);
  assertPdfHeader(bytes, reportId);

  const pdfDir = options.pdfDir ?? resolve('reports');
  mkdirSync(pdfDir, { recursive: true });
  const filename = `${snapshot.workspace.slug}_${snapshot.period_start}_${snapshot.period_end}_${reportId.slice(0, 8)}.pdf`;
  const pdfPath = join(pdfDir, filename);
  writeFileSync(pdfPath, bytes);

  db.update(reports)
    .set({ pdfPath })
    .where(eq(reports.id, reportId))
    .run();

  logActivity(db, {
    workspaceId: snapshot.workspace.id,
    actorType: options.actorType ?? 'user',
    actorId: options.actorId ?? 'system',
    action: 'report.pdf_rendered',
    status: 'success',
    summary: `PDF rendered for report "${snapshot.title}" (${bytes.length} bytes)`,
    metadata: { report_id: reportId, pdf_path: pdfPath },
  });

  return { reportId, pdfPath, byteLength: bytes.length };
}
