/**
 * Report emailer (plan sections 2 and 4, P6).
 *
 * Nodemailer is NOT installed in this wave (parallel agents share one
 * lockfile; a central install lands later), so the SMTP transport is
 * injected: sendReportEmail accepts a transport, and the default factory
 * dynamically imports 'nodemailer' and throws a clear, catchable
 * EmailDependencyMissingError when it is absent or the SMTP environment
 * is incomplete. The dynamic import goes through a `string`-typed
 * specifier on purpose: a literal import would fail the package
 * typecheck while nodemailer is uninstalled. No credentials are ever
 * logged.
 *
 * This module is a mechanism, not a permission: whether an email may go
 * to a client is decided by the caller (P9 worker schedules, P7 routes)
 * under rule R16. The emailer itself only sends what it is asked to send,
 * to a report that already has a rendered PDF attached (a report with no
 * PDF cannot be emailed — the attachment is the report).
 *
 * Recipient addresses are never written to the activity log (only the
 * count), keeping PII out of the audit trail.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import { readReportRow, type ReportSnapshot } from './builder';
import { escapeHtml, formatReportValue } from './format';

/** Nodemailer is absent, or the SMTP environment is incomplete. */
export class EmailDependencyMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailDependencyMissingError';
  }
}

/** The report has no rendered PDF to attach (or the file is gone). */
export class ReportPdfMissingError extends Error {
  readonly reportId: string;

  constructor(reportId: string, pdfPath?: string) {
    super(
      pdfPath === undefined
        ? `report ${reportId} has no rendered PDF; render it before emailing`
        : `rendered PDF for report ${reportId} is missing on disk: ${pdfPath}`,
    );
    this.name = 'ReportPdfMissingError';
    this.reportId = reportId;
  }
}

/** A recipient address failed validation, or the list was empty. */
export class InvalidRecipientError extends Error {
  readonly recipient: string;

  constructor(recipient: string) {
    super(`invalid email recipient: ${recipient}`);
    this.name = 'InvalidRecipientError';
    this.recipient = recipient;
  }
}

/** One email attachment (Nodemailer-compatible shape, minimal). */
export interface MailAttachment {
  filename: string;
  content: Uint8Array;
  contentType: string;
}

/** The message shape a transport must accept. */
export interface MailMessage {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  attachments: MailAttachment[];
}

/** Nodemailer-compatible transport interface (injectable for tests). */
export interface MailTransport {
  sendMail(message: MailMessage): Promise<{ messageId: string }>;
}

/** Minimal structural view of the nodemailer module surface used here. */
interface NodemailerModule {
  createTransport?: (
    options: Record<string, unknown>,
  ) => {
    sendMail: (
      message: Record<string, unknown>,
    ) => Promise<{ messageId: string }>;
  };
}

/**
 * Default transport from the SMTP environment (SMTP_HOST, SMTP_PORT,
 * SMTP_USER/SMTP_PASSWORD, SMTP_FROM — documented in .env.example).
 * Throws EmailDependencyMissingError naming exactly what is missing.
 */
async function defaultTransport(): Promise<MailTransport> {
  let mod: unknown;
  try {
    const specifier: string = 'nodemailer';
    mod = (await import(specifier)) as unknown;
  } catch {
    throw new EmailDependencyMissingError(
      'nodemailer is not installed; install it (see REQUIRED-DEPS in the P6 build notes) before sending real email',
    );
  }
  const createTransport = (mod as NodemailerModule).createTransport;
  if (typeof createTransport !== 'function') {
    throw new EmailDependencyMissingError(
      'nodemailer module has no createTransport export',
    );
  }
  const host = process.env.SMTP_HOST;
  if (host === undefined || host === '') {
    throw new EmailDependencyMissingError(
      'SMTP_HOST is not set; configure SMTP in the environment before sending real email',
    );
  }
  const portRaw = process.env.SMTP_PORT;
  const port = portRaw === undefined || portRaw === '' ? 587 : Number(portRaw);
  if (!Number.isInteger(port) || port <= 0) {
    throw new EmailDependencyMissingError(
      `SMTP_PORT is not a valid port number: ${portRaw ?? ''}`,
    );
  }
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const transport = createTransport({
    host,
    port,
    secure: port === 465,
    ...(user !== undefined &&
    user !== '' &&
    pass !== undefined &&
    pass !== ''
      ? { auth: { user, pass } }
      : {}),
  });
  return {
    sendMail: async (message: MailMessage) => {
      const info = await transport.sendMail({
        from: message.from,
        to: message.to.join(', '),
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: message.attachments.map((attachment) => ({
          filename: attachment.filename,
          content: Buffer.from(attachment.content),
          contentType: attachment.contentType,
        })),
      });
      return { messageId: info.messageId };
    },
  };
}

const emailAddressSchema = z.string().email();

/** Trim, validate, and dedupe recipients. Throws InvalidRecipientError. */
function dedupeAndValidateRecipients(
  recipients: readonly string[],
): string[] {
  const seen = new Set<string>();
  const validated: string[] = [];
  for (const raw of recipients) {
    const address = raw.trim();
    if (!emailAddressSchema.safeParse(address).success) {
      throw new InvalidRecipientError(raw);
    }
    if (!seen.has(address)) {
      seen.add(address);
      validated.push(address);
    }
  }
  if (validated.length === 0) {
    throw new InvalidRecipientError('(no recipients supplied)');
  }
  return validated;
}

/**
 * Plain-text email body for a report. States the data mode plainly:
 * demo reports say so in the body, not just in the PDF (R25).
 */
export function buildReportEmailText(snapshot: ReportSnapshot): string {
  const lines = [
    `${snapshot.workspace.name} — marketing report`,
    `Period: ${snapshot.period_start} to ${snapshot.period_end}`,
    `Currency: ${snapshot.workspace.currency}`,
  ];
  if (snapshot.data_mode === 'demo') {
    lines.push(
      'This report contains SAMPLE DEMO DATA — sample figures only, not real business results.',
    );
  }
  lines.push('');
  for (const kpi of snapshot.overview.kpis) {
    lines.push(
      `${kpi.label}: ${formatReportValue(kpi.value, kpi.unit, { key: kpi.key, currency: kpi.currency ?? snapshot.workspace.currency })}`,
    );
  }
  if (snapshot.ai_summary !== null) {
    lines.push('', 'Summary:', snapshot.ai_summary);
  } else if (snapshot.ai_status === 'fallback_no_quota') {
    lines.push(
      '',
      'An AI summary was requested but is unavailable (no key or quota exhausted). The figures in this report are complete without it.',
    );
  }
  lines.push(
    '',
    'The full branded report is attached as a PDF, with per-channel breakdowns and source details.',
    `Generated ${snapshot.generated_at}.`,
  );
  return lines.join('\n');
}

/** Minimal styled HTML body carrying the same numbers as the text body. */
export function buildReportEmailHtml(snapshot: ReportSnapshot): string {
  const rows = snapshot.overview.kpis
    .map(
      (kpi) =>
        `<tr><td>${escapeHtml(kpi.label)}</td><td><strong>${escapeHtml(formatReportValue(kpi.value, kpi.unit, { key: kpi.key, currency: kpi.currency ?? snapshot.workspace.currency }))}</strong></td></tr>`,
    )
    .join('');
  const demoNotice =
    snapshot.data_mode === 'demo'
      ? '<p><strong>This report contains SAMPLE DEMO DATA — sample figures only, not real business results.</strong></p>'
      : '';
  const summary =
    snapshot.ai_summary !== null
      ? `<h2>Summary</h2><p>${escapeHtml(snapshot.ai_summary)}</p>`
      : '';
  return (
    `<h1>${escapeHtml(snapshot.workspace.name)} — marketing report</h1>` +
    `<p>Period: ${escapeHtml(snapshot.period_start)} to ${escapeHtml(snapshot.period_end)} &middot; Currency: ${escapeHtml(snapshot.workspace.currency)}</p>` +
    demoNotice +
    `<table><tbody>${rows}</tbody></table>` +
    summary +
    '<p>The full branded report is attached as a PDF, with per-channel breakdowns and source details.</p>'
  );
}

export interface SendReportEmailOptions {
  /** Injected transport. Defaults to the nodemailer SMTP factory. */
  transport?: MailTransport;
  /** Sender address. Defaults to SMTP_FROM. */
  from?: string;
  actorType?: 'user' | 'autonomous_worker';
  actorId?: string;
}

export interface SentReportEmail {
  messageId: string;
  recipientCount: number;
  pdfPath: string;
}

/**
 * Email a stored report (with its rendered PDF attached) to recipients.
 * Throws ReportPdfMissingError when the report has no PDF yet,
 * InvalidRecipientError for a bad or empty recipient list, and
 * EmailDependencyMissingError when no transport can be built. A failed
 * send is logged (status 'failed') and the original error rethrown —
 * a silent email failure must never look like a success (R17).
 */
export async function sendReportEmail(
  db: AppDatabase,
  reportId: string,
  recipients: readonly string[],
  options: SendReportEmailOptions = {},
): Promise<SentReportEmail> {
  const { row, snapshot } = readReportRow(db, reportId);
  const pdfPath = row.pdfPath;
  if (pdfPath === null) {
    throw new ReportPdfMissingError(reportId);
  }
  let pdfBytes: Buffer;
  try {
    pdfBytes = readFileSync(pdfPath);
  } catch {
    throw new ReportPdfMissingError(reportId, pdfPath);
  }
  const to = dedupeAndValidateRecipients(recipients);
  const from = options.from ?? process.env.SMTP_FROM;
  if (from === undefined || from === '') {
    throw new EmailDependencyMissingError(
      'SMTP_FROM is not set and no from address was supplied',
    );
  }
  const transport = options.transport ?? (await defaultTransport());
  const subject = `${snapshot.workspace.name} marketing report: ${snapshot.period_start} to ${snapshot.period_end}`;
  const message: MailMessage = {
    from,
    to,
    subject,
    text: buildReportEmailText(snapshot),
    html: buildReportEmailHtml(snapshot),
    attachments: [
      {
        filename: basename(pdfPath),
        content: pdfBytes,
        contentType: 'application/pdf',
      },
    ],
  };

  let messageId: string;
  try {
    ({ messageId } = await transport.sendMail(message));
  } catch (error) {
    logActivity(db, {
      workspaceId: snapshot.workspace.id,
      actorType: options.actorType ?? 'user',
      actorId: options.actorId ?? 'system',
      action: 'report.email_failed',
      status: 'failed',
      summary: `Failed to email report "${snapshot.title}" to ${to.length} recipient(s)`,
      metadata: { report_id: reportId, recipient_count: to.length },
    });
    throw error;
  }

  logActivity(db, {
    workspaceId: snapshot.workspace.id,
    actorType: options.actorType ?? 'user',
    actorId: options.actorId ?? 'system',
    action: 'report.emailed',
    status: 'success',
    summary: `Report "${snapshot.title}" emailed to ${to.length} recipient(s)`,
    metadata: { report_id: reportId, recipient_count: to.length, message_id: messageId },
  });

  return { messageId, recipientCount: to.length, pdfPath };
}
