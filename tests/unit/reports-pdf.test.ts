/**
 * PDF renderer plumbing tests (P6).
 *
 * Most rendering goes through an injected fake browser factory returning
 * canned PDF bytes: those tests prove the plumbing (snapshot -> HTML ->
 * bytes -> file -> row pointer + header validation). One test renders
 * for real through the default Playwright factory and needs a Chromium
 * browser installed (`npx playwright install chromium`, or the manual
 * Chrome-for-Testing layout documented in the project notes).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildReportPrintHtml,
  generateReportSnapshot,
  getActivityLog,
  getReportRow,
  InvalidPdfError,
  renderReportPdf,
  ReportNotFoundError,
  type PdfRenderJob,
} from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';

const START = '2026-10-01';
const END = '2026-10-10';
const FAKE_PDF = new Uint8Array(Buffer.from('%PDF-1.4 fake pdf bytes\n'));

function fakeFactory(jobs: PdfRenderJob[], bytes: Uint8Array) {
  return async (job: PdfRenderJob): Promise<Uint8Array> => {
    jobs.push(job);
    return bytes;
  };
}

describe('PDF renderer plumbing', () => {
  let tdb: TestDb;
  let pdfDir: string;

  beforeEach(() => {
    tdb = createTestDb();
    pdfDir = mkdtempSync(join(tmpdir(), 'dmad-pdf-'));
  });

  afterEach(() => {
    tdb.cleanup();
    rmSync(pdfDir, { recursive: true, force: true });
  });

  function seedReport(workspaceId: string, isDemo: 0 | 1) {
    seedWorkspace(tdb.db, { id: workspaceId, isDemo, name: 'Acme Test' });
    seedKpiFixture(tdb.db, workspaceId, isDemo);
    return generateReportSnapshot(tdb.db, workspaceId, START, END, false);
  }

  it('writes a valid PDF file and records its path, leaving the snapshot untouched', async () => {
    const generated = seedReport('ws_pdf', 0);
    const beforeJson = getReportRow(tdb.db, generated.id)?.snapshotJson;
    const jobs: PdfRenderJob[] = [];

    const rendered = await renderReportPdf(tdb.db, generated.id, {
      browserFactory: fakeFactory(jobs, FAKE_PDF),
      pdfDir,
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.html).toContain('Acme Test');
    expect(jobs[0]?.url).toBeUndefined();
    expect(rendered.reportId).toBe(generated.id);
    expect(rendered.byteLength).toBe(FAKE_PDF.length);
    expect(existsSync(rendered.pdfPath)).toBe(true);
    const written = readFileSync(rendered.pdfPath);
    expect(written.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(getReportRow(tdb.db, generated.id)?.pdfPath).toBe(rendered.pdfPath);
    // Snapshot immutability: rendering never rewrites snapshot_json.
    expect(getReportRow(tdb.db, generated.id)?.snapshotJson).toBe(beforeJson);
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_pdf' });
    expect(
      entries.some((entry) => entry.action === 'report.pdf_rendered'),
    ).toBe(true);
  });

  it('uses the print-route URL when printUrlBase is supplied', async () => {
    const generated = seedReport('ws_url', 0);
    const jobs: PdfRenderJob[] = [];

    await renderReportPdf(tdb.db, generated.id, {
      browserFactory: fakeFactory(jobs, FAKE_PDF),
      pdfDir,
      printUrlBase: 'http://localhost:3000/',
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.url).toBe(
      `http://localhost:3000/reports/${generated.id}/print`,
    );
    expect(jobs[0]?.html).toBeUndefined();
  });

  it('rejects non-PDF output and leaves pdf_path unset', async () => {
    const generated = seedReport('ws_badpdf', 0);
    const notPdf = new Uint8Array(Buffer.from('hello, not a pdf'));

    await expect(
      renderReportPdf(tdb.db, generated.id, {
        browserFactory: fakeFactory([], notPdf),
        pdfDir,
      }),
    ).rejects.toThrow(InvalidPdfError);
    expect(getReportRow(tdb.db, generated.id)?.pdfPath).toBeNull();
  });

  it('throws for an unknown report id', async () => {
    await expect(
      renderReportPdf(tdb.db, 'nope', {
        browserFactory: fakeFactory([], FAKE_PDF),
        pdfDir,
      }),
    ).rejects.toThrow(ReportNotFoundError);
  });

  it('renders a real PDF through the default factory when a Chromium browser is available', async () => {
    const generated = seedReport('ws_realpdf', 0);
    const beforeJson = getReportRow(tdb.db, generated.id)?.snapshotJson;
    const rendered = await renderReportPdf(tdb.db, generated.id, { pdfDir });
    expect(rendered.byteLength).toBeGreaterThan(20_000);
    const bytes = readFileSync(rendered.pdfPath);
    expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(bytes.length).toBe(rendered.byteLength);
    expect(getReportRow(tdb.db, generated.id)?.pdfPath).toBe(rendered.pdfPath);
    // The stored snapshot is immutable: rendering must never rewrite it.
    expect(getReportRow(tdb.db, generated.id)?.snapshotJson).toBe(beforeJson);
  });

  it('print HTML carries the brand, period, demo banner, and escaped values', () => {
    const generated = seedReport('ws_html', 1);
    const snapshot = generated.snapshot;
    snapshot.workspace.name = 'Acme <script>alert(1)</script>';
    snapshot.workspace.brand_primary_hex = 'not-a-color';

    const html = buildReportPrintHtml(snapshot);

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('SAMPLE DEMO DATA');
    expect(html).toContain('2026-10-01 to 2026-10-10');
    // Invalid brand hex falls back to the default primary colour.
    expect(html).toContain('#E85D00');
    expect(html).not.toContain('not-a-color');

    const branded = { ...snapshot };
    branded.workspace = {
      ...snapshot.workspace,
      brand_primary_hex: '#123456',
    };
    expect(buildReportPrintHtml(branded)).toContain('#123456');
  });
});
