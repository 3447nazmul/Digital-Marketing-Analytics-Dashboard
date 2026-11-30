/**
 * Report emailer tests (P6).
 *
 * Sends go through an injected fake transport, except the default-factory
 * delivery test, which delivers through the real nodemailer SMTP
 * transport to a local in-test SMTP sink (no Mailpit: the Mailpit binary
 * could not be fetched in this sandbox — the sink round-trip is the
 * honest substitute, recorded in the project notes).
 */
import { createServer, type AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EmailDependencyMissingError,
  generateReportSnapshot,
  getActivityLog,
  InvalidRecipientError,
  renderReportPdf,
  ReportPdfMissingError,
  sendReportEmail,
  type MailMessage,
  type MailTransport,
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

class FakeTransport implements MailTransport {
  readonly sent: MailMessage[] = [];
  failNext: Error | null = null;

  async sendMail(message: MailMessage): Promise<{ messageId: string }> {
    if (this.failNext !== null) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    this.sent.push(message);
    return { messageId: `msg-${this.sent.length}` };
  }
}

describe('Report emailer', () => {
  let tdb: TestDb;
  let pdfDir: string;

  beforeEach(() => {
    tdb = createTestDb();
    pdfDir = mkdtempSync(join(tmpdir(), 'dmad-mail-'));
  });

  afterEach(() => {
    tdb.cleanup();
    rmSync(pdfDir, { recursive: true, force: true });
  });

  /** Seed data, build a snapshot, render a fake PDF. Returns id + path. */
  async function seedRenderedReport(
    workspaceId: string,
    isDemo: 0 | 1,
  ): Promise<{ reportId: string; pdfPath: string }> {
    seedWorkspace(tdb.db, { id: workspaceId, isDemo, name: 'Acme Test' });
    seedKpiFixture(tdb.db, workspaceId, isDemo);
    const generated = generateReportSnapshot(
      tdb.db,
      workspaceId,
      START,
      END,
      false,
    );
    const factory = async (_job: PdfRenderJob): Promise<Uint8Array> => FAKE_PDF;
    const rendered = await renderReportPdf(tdb.db, generated.id, {
      browserFactory: factory,
      pdfDir,
    });
    return { reportId: generated.id, pdfPath: rendered.pdfPath };
  }

  it('sends exactly one email with the PDF attached', async () => {
    const { reportId, pdfPath } = await seedRenderedReport('ws_mail', 0);
    const transport = new FakeTransport();

    const sent = await sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
      transport,
      from: 'reports@example.test',
    });

    expect(sent.messageId).toBe('msg-1');
    expect(sent.recipientCount).toBe(1);
    expect(sent.pdfPath).toBe(pdfPath);
    expect(transport.sent).toHaveLength(1);
    const message = transport.sent[0]!;
    expect(message.from).toBe('reports@example.test');
    expect(message.to).toEqual(['owner@example.test']);
    expect(message.subject).toContain('Acme Test');
    expect(message.subject).toContain('2026-10-01 to 2026-10-10');
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0]?.contentType).toBe('application/pdf');
    expect(message.attachments[0]?.filename.endsWith('.pdf')).toBe(true);
    expect(Buffer.from(message.attachments[0]?.content ?? [])).toEqual(
      readFileSync(pdfPath),
    );
    expect(message.text).toContain('2026-10-01 to 2026-10-10');
    expect(message.text).not.toContain('SAMPLE DEMO DATA');

    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_mail' });
    expect(
      entries.some((entry) => entry.action === 'report.emailed'),
    ).toBe(true);
    // Recipient addresses are never logged (PII stays out of the log).
    expect(
      entries.every(
        (entry) => !JSON.stringify(entry).includes('owner@example.test'),
      ),
    ).toBe(true);
  });

  it('labels demo data in the email body', async () => {
    const { reportId } = await seedRenderedReport('ws_demomail', 1);
    const transport = new FakeTransport();

    await sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
      transport,
      from: 'reports@example.test',
    });

    expect(transport.sent[0]?.text).toContain('SAMPLE DEMO DATA');
    expect(transport.sent[0]?.html).toContain('SAMPLE DEMO DATA');
  });

  it('dedupes recipients', async () => {
    const { reportId } = await seedRenderedReport('ws_dupe', 0);
    const transport = new FakeTransport();

    const sent = await sendReportEmail(
      tdb.db,
      reportId,
      ['a@example.test', 'b@example.test', 'a@example.test'],
      { transport, from: 'reports@example.test' },
    );

    expect(sent.recipientCount).toBe(2);
    expect(transport.sent[0]?.to).toEqual(['a@example.test', 'b@example.test']);
  });

  it('rejects invalid and empty recipient lists without sending', async () => {
    const { reportId } = await seedRenderedReport('ws_badrcpt', 0);
    const transport = new FakeTransport();

    await expect(
      sendReportEmail(tdb.db, reportId, ['not-an-email'], {
        transport,
        from: 'reports@example.test',
      }),
    ).rejects.toThrow(InvalidRecipientError);
    await expect(
      sendReportEmail(tdb.db, reportId, [], {
        transport,
        from: 'reports@example.test',
      }),
    ).rejects.toThrow(InvalidRecipientError);
    expect(transport.sent).toHaveLength(0);
  });

  it('refuses to email a report with no rendered PDF', async () => {
    seedWorkspace(tdb.db, { id: 'ws_nopdf', isDemo: 0, name: 'No PDF Co' });
    const generated = generateReportSnapshot(
      tdb.db,
      'ws_nopdf',
      START,
      END,
      false,
    );
    const transport = new FakeTransport();

    await expect(
      sendReportEmail(tdb.db, generated.id, ['owner@example.test'], {
        transport,
        from: 'reports@example.test',
      }),
    ).rejects.toThrow(ReportPdfMissingError);
    expect(transport.sent).toHaveLength(0);
  });

  it('refuses when the PDF file is gone from disk', async () => {
    const { reportId, pdfPath } = await seedRenderedReport('ws_gone', 0);
    unlinkSync(pdfPath);
    const transport = new FakeTransport();

    await expect(
      sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
        transport,
        from: 'reports@example.test',
      }),
    ).rejects.toThrow(ReportPdfMissingError);
    expect(transport.sent).toHaveLength(0);
  });

  it('logs a failed send and rethrows the transport error', async () => {
    const { reportId } = await seedRenderedReport('ws_fail', 0);
    const transport = new FakeTransport();
    transport.failNext = new Error('SMTP connection refused');

    await expect(
      sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
        transport,
        from: 'reports@example.test',
      }),
    ).rejects.toThrow('SMTP connection refused');

    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_fail' });
    expect(
      entries.some((entry) => entry.action === 'report.email_failed'),
    ).toBe(true);
  });

  it('delivers one email with the PDF attached through the default SMTP transport (local sink)', async () => {
    const { reportId, pdfPath } = await seedRenderedReport('ws_sink', 0);
    const pdfBytes = readFileSync(pdfPath);
    const received: string[] = [];
    const server = createServer((socket) => {
      socket.write('220 dmad-sink ready\r\n');
      let buf = '';
      let inData = false;
      let data = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buf.indexOf('\r\n.\r\n');
            if (end === -1) {
              data += buf;
              buf = '';
              break;
            }
            data += buf.slice(0, end);
            buf = buf.slice(end + 5);
            received.push(data);
            data = '';
            inData = false;
            socket.write('250 OK queued\r\n');
            continue;
          }
          const idx = buf.indexOf('\r\n');
          if (idx === -1) break;
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const verb = line.split(' ')[0];
          if (verb === 'EHLO' || verb === 'HELO') {
            socket.write('250-Hello\r\n250 8BITMIME\r\n');
          } else if (verb === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (verb === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const prevHost = process.env.SMTP_HOST;
    const prevPort = process.env.SMTP_PORT;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(port);
    try {
      const sent = await sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
        from: 'reports@example.test',
      });
      expect(sent.messageId).toBeTruthy();
      expect(received).toHaveLength(1);
      expect(received[0]).toContain('Content-Type: application/pdf');
      expect(received[0]).toContain(
        Buffer.from(pdfBytes).toString('base64').slice(0, 48),
      );
    } finally {
      if (prevHost === undefined) delete process.env.SMTP_HOST;
      else process.env.SMTP_HOST = prevHost;
      if (prevPort === undefined) delete process.env.SMTP_PORT;
      else process.env.SMTP_PORT = prevPort;
      server.close();
    }
  });

  it('default factory throws a clear error when SMTP_HOST is not set', async () => {
    const { reportId } = await seedRenderedReport('ws_nosmtp', 0);
    const prevHost = process.env.SMTP_HOST;
    const prevPort = process.env.SMTP_PORT;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    try {
      await expect(
        sendReportEmail(tdb.db, reportId, ['owner@example.test'], {
          from: 'reports@example.test',
        }),
      ).rejects.toThrow(EmailDependencyMissingError);
    } finally {
      if (prevHost !== undefined) process.env.SMTP_HOST = prevHost;
      if (prevPort !== undefined) process.env.SMTP_PORT = prevPort;
    }
  });
});
