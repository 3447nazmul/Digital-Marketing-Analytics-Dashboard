/**
 * Job handler contract (P9).
 *
 * Every job is a pure function of (db, workspace, window, context):
 * the runner owns locking, retries, and activity logging; the handler
 * owns the domain work. Handlers never spend money, edit campaigns, or
 * message clients (R14–R16) — they monitor, draft, generate, and alert
 * the owner only.
 */
import type {
  AlertEmailSender,
  AlertWebhookEmitter,
  AppDatabase,
  GeminiClient,
  MailTransport,
  PdfBrowserFactory,
} from '@dmad/core';
import type { Clock } from '../clock';
import type { WorkspaceRow } from './shared';

export type JobName = 'anomaly-scan' | 'goal-check' | 'weekly-report' | 'recommendation-draft';

export type GoalPeriod = 'daily' | 'weekly' | 'monthly';

/** The idempotency window a run covers. `key` scopes the job_runs lock. */
export interface JobWindow {
  /** Stable window identity, e.g. `2026-10-29` or `2026-10-20..2026-10-26`. */
  key: string;
  startDate: string;
  endDate: string;
}

export interface JobContext {
  now: Date;
  clock: Clock;
  /** Injected Gemini client (tests); P5 falls back to the env client. */
  gemini?: GeminiClient;
  /** Injected SMTP transport (tests); P6 falls back to the SMTP factory. */
  mailTransport?: MailTransport;
  /** Injected PDF browser factory (tests); P6 falls back to Playwright. */
  browserFactory?: PdfBrowserFactory;
  /** Owner-email sender override for alert dispatch (tests). */
  emailSender?: AlertEmailSender;
  /** Webhook emitter override for alert dispatch (tests). */
  webhookEmitter?: AlertWebhookEmitter;
  /** Weekly-report email gate (R16): disabled unless explicitly enabled. */
  email?: { enabled: boolean; recipients: string[]; from?: string };
  /** Directory for rendered PDFs (tests). */
  pdfDir?: string;
}

export interface JobHandler {
  /**
   * Compute the window for a run at `now`, or null when there is no
   * work for this invocation (e.g. goal-check with no goals of the
   * requested period). Null means "skip, log, claim no lock row".
   */
  windowFor: (
    db: AppDatabase,
    workspace: WorkspaceRow,
    now: Date,
    period?: GoalPeriod,
  ) => JobWindow | null;
  /** Execute the job. Returns summary counts for the activity log. */
  run: (
    db: AppDatabase,
    workspace: WorkspaceRow,
    window: JobWindow,
    ctx: JobContext,
  ) => Promise<Record<string, unknown>>;
}
