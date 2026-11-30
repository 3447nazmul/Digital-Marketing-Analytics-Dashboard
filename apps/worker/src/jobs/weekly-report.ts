/**
 * Weekly-report job (P9, plan section 4 + R16).
 *
 * Runs Monday 08:00 workspace time for the previous completed ISO week
 * (Monday..Sunday). Builds one AI summary (1 bounded call, P5 handles
 * consent/quota fallback), one immutable snapshot, and one PDF.
 *
 * Honesty mapping for the snapshot's ai_status (P6 derivation): the
 * caller-supplied summary text is stored ONLY when P5 actually
 * generated it. A deterministic fallback (quota/consent) is passed as
 * "no summary" with includeAi=true, so the snapshot honestly reads
 * 'fallback_no_quota' / 'skipped' instead of mislabelling fallback
 * text as AI-generated.
 *
 * Email (R16) is sent ONLY when the caller explicitly enables it with
 * recipients — the schedule approval lives with the caller (P7
 * settings), never assumed here. A resend guard checks the activity
 * log for a prior successful send of the same report id, so a retried
 * run never emails the same report twice. The report row itself is
 * reused across retries (existingAutonomousReport), so a retry never
 * inserts a duplicate report.
 */
import {
  detectAnomalies,
  generateReportSnapshot,
  generateWeeklySummary,
  logActivity,
  renderReportPdf,
  sendReportEmail,
  type AppDatabase,
} from '@dmad/core';
import {
  existingAutonomousReport,
  localDateString,
  ownerEmail,
  previousIsoWeek,
  wasReportEmailed,
} from './shared';
import type { JobHandler, JobWindow } from './types';
import type { WorkspaceRow } from './shared';

export const weeklyReportJob: JobHandler = {
  windowFor(_db, workspace, now) {
    const today = localDateString(now, workspace.timezone);
    const { monday, sunday } = previousIsoWeek(today);
    return { key: `week:${monday}..${sunday}`, startDate: monday, endDate: sunday };
  },
  async run(db, workspace, window, ctx) {
    const anomalies = detectAnomalies(db, workspace.id).anomalies;
    const summary = await generateWeeklySummary(
      db,
      workspace.id,
      window.startDate,
      window.endDate,
      { gemini: ctx.gemini, anomalies, actorId: 'worker' },
    );

    const existingId = existingAutonomousReport(
      db,
      workspace.id,
      window.startDate,
      window.endDate,
    );
    let reportId = existingId;
    let snapshotCreated = false;
    if (reportId === null) {
      // P6 derives ai_status from the supplied text: only a genuinely
      // generated summary may be stored as one (see header note).
      // includeAi stays true for the quota-fallback case so the
      // snapshot honestly reads 'fallback_no_quota', not 'skipped'.
      const generated = generateReportSnapshot(
        db,
        workspace.id,
        window.startDate,
        window.endDate,
        summary.ai_status !== 'skipped',
        {
          aiSummary: summary.ai_status === 'generated' ? summary.summary : null,
          createdBy: 'autonomous_worker',
          actorId: 'worker',
          title: `Weekly report ${window.startDate} to ${window.endDate}`,
        },
      );
      reportId = generated.id;
      snapshotCreated = true;
    }

    const rendered = await renderReportPdf(db, reportId, {
      browserFactory: ctx.browserFactory,
      pdfDir: ctx.pdfDir,
      actorType: 'autonomous_worker',
      actorId: 'worker',
    });

    let emailSent = false;
    let emailSkippedReason: string | null = null;
    const email = ctx.email;
    if (email === undefined || !email.enabled || email.recipients.length === 0) {
      emailSkippedReason = 'email_not_enabled';
    } else if (wasReportEmailed(db, workspace.id, reportId)) {
      emailSkippedReason = 'already_sent';
    } else {
      const recipients = email.recipients;
      const sent = await sendReportEmail(db, reportId, recipients, {
        transport: ctx.mailTransport,
        from: email.from,
        actorType: 'autonomous_worker',
        actorId: 'worker',
      });
      emailSent = sent.recipientCount > 0;
    }
    if (emailSkippedReason !== null) {
      logActivity(db, {
        workspaceId: workspace.id,
        actorType: 'autonomous_worker',
        actorId: 'worker',
        action: 'worker.report_email_skipped',
        status: 'success',
        summary: `Weekly report ${reportId} email skipped (${emailSkippedReason})`,
        metadata: { report_id: reportId, reason: emailSkippedReason },
      });
    }

    // Default recipient hint for the caller: the owner's address is
    // recorded (never used to send without the explicit gate above).
    const owner = ownerEmail(db, workspace.id);

    return {
      report_id: reportId,
      snapshot_created: snapshotCreated,
      pdf_path: rendered.pdfPath,
      pdf_bytes: rendered.byteLength,
      ai_status: summary.ai_status,
      email_sent: emailSent,
      email_skipped_reason: emailSkippedReason,
      owner_email_known: owner !== null,
    };
  },
};
