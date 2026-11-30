/**
 * Job runner (P9, plan sections 4 + 8-P9).
 *
 * Owns the job_runs contract: one row per (job, workspace, window).
 * A run claims its row with a single atomic INSERT OR IGNORE; a second
 * concurrent claim for the same window is skipped, never run twice.
 * Failures retry up to 3 times with exponential backoff (5m, 15m, 60m)
 * and every outcome — started, completed, failed, skipped — is written
 * to the append-only activity_log (R17).
 *
 * All job_runs access uses raw SQL through db.$client: importing
 * drizzle-orm operators directly from this package would hit the pnpm
 * strict-isolation trap P1/P4 documented (drizzle-orm is a dependency
 * of @dmad/core, not of @dmad/worker). Single-statement INSERT/UPDATE
 * claims are atomic under SQLite's writer serialization, so two
 * processes racing the same window cannot both win.
 */
import { randomUUID } from 'node:crypto';
import {
  createWebhookSecretResolver,
  emitWebhookEvent,
  logActivity,
  type AlertEmailSender,
  type AlertWebhookEmitter,
  type AppDatabase,
  type GeminiClient,
  type MailTransport,
  type PdfBrowserFactory,
} from '@dmad/core';
import { FixedClock, systemClock, type Clock } from './clock';
import { JOB_HANDLERS, type JobHandler, type JobName, type JobWindow } from './jobs/index';
import { readWorkspace } from './jobs/shared';

export const MAX_ATTEMPTS = 4; // initial attempt + 3 retries (plan section 4)
export const RETRY_BACKOFF_MINUTES: readonly number[] = [5, 15, 60];
export const DEFAULT_STALE_LOCK_MINUTES = 60;

export type JobRunStatus = 'completed' | 'failed' | 'skipped';

export type JobSkipReason =
  | 'already_completed'
  | 'already_running'
  | 'awaiting_retry'
  | 'retries_exhausted'
  | 'workspace_not_found'
  | 'no_matching_goals';

export interface RunJobOptions {
  /** Instant the run is evaluated at (defaults to the runner clock). */
  now?: Date;
  /** Goal-check cadence being evaluated (goal-check job only). */
  period?: 'daily' | 'weekly' | 'monthly';
  /** Injected Gemini client (tests); defaults to the environment client inside P5. */
  gemini?: GeminiClient;
  /** Injected SMTP transport (tests); defaults to the P6 SMTP factory. */
  mailTransport?: MailTransport;
  /** Injected PDF browser factory (tests); defaults to the P6 Playwright factory. */
  browserFactory?: PdfBrowserFactory;
  /** Owner-email sender override for alert dispatch (tests). */
  emailSender?: AlertEmailSender;
  /** Webhook emitter override for alert dispatch (tests). */
  webhookEmitter?: AlertWebhookEmitter;
  /**
   * Weekly-report email gate (R16). Email is sent ONLY when enabled is
   * true and recipients are supplied — the caller (P7 settings) owns
   * the approval. Default: disabled; the report + PDF are still built.
   */
  email?: { enabled: boolean; recipients: string[]; from?: string };
  /** Directory for rendered report PDFs (tests); defaults to P6's <cwd>/reports. */
  pdfDir?: string;
}

export interface JobRunResult {
  jobName: JobName;
  workspaceId: string;
  status: JobRunStatus;
  skipReason?: JobSkipReason;
  /** 1-based attempt number that produced this result. */
  attempt: number;
  lockKey: string;
  /** Handler summary counts (alerts created, report id, ...). */
  summary?: Record<string, unknown>;
  /** Failure message when status is 'failed'. */
  error?: string;
  startedAt: string;
  finishedAt: string;
}

export interface RunnerOptions {
  clock?: Clock;
  /** Minutes after which a 'running' row is treated as stale and reclaimable. */
  staleLockMinutes?: number;
  maxAttempts?: number;
  retryBackoffMinutes?: readonly number[];
}

interface JobRunRow {
  id: string;
  job_name: string;
  workspace_id: string | null;
  lock_key: string;
  status: string | null;
  attempt: number | null;
  next_retry_at: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
}

function toIso(date: Date): string {
  return date.toISOString();
}

function addMinutes(instant: Date, minutes: number): Date {
  return new Date(instant.getTime() + minutes * 60_000);
}

function readJobRun(db: AppDatabase, lockKey: string): JobRunRow | undefined {
  return db.$client
    .prepare('SELECT * FROM job_runs WHERE lock_key = ?')
    .get(lockKey) as JobRunRow | undefined;
}

/**
 * Claim a window for execution. Returns the attempt number when the
 * claim won, or null when the window must be skipped (with the reason
 * and the row that blocked it). Claim statements are single atomic
 * writes; a concurrent claimant loses the race and skips.
 */
function claimWindow(
  db: AppDatabase,
  jobName: JobName,
  workspaceId: string,
  lockKey: string,
  now: Date,
  options: { staleLockMinutes: number; maxAttempts: number },
): { attempt: number } | { skipped: JobSkipReason; row: JobRunRow } {
  const startedAt = toIso(now);
  const inserted = db.$client
    .prepare(
      'INSERT OR IGNORE INTO job_runs ' +
        '(id, job_name, workspace_id, lock_key, status, attempt, started_at) ' +
        'VALUES (?, ?, ?, ?, ?, 1, ?)',
    )
    .run(randomUUID(), jobName, workspaceId, lockKey, 'running', startedAt) as {
    changes: number;
  };
  if (inserted.changes === 1) {
    return { attempt: 1 };
  }
  const row = readJobRun(db, lockKey);
  if (row === undefined) {
    // Lost a race with a row that vanished; treat as a fresh claim.
    return { attempt: 1 };
  }
  const attempt = row.attempt ?? 1;
  if (row.status === 'completed') {
    return { skipped: 'already_completed', row };
  }
  if (row.status === 'running') {
    const startedMs = row.started_at === null ? 0 : Date.parse(row.started_at);
    const stale = now.getTime() - startedMs > options.staleLockMinutes * 60_000;
    if (!stale) {
      return { skipped: 'already_running', row };
    }
    const reclaimed = db.$client
      .prepare(
        'UPDATE job_runs SET status = ?, attempt = ?, started_at = ?, ' +
          'error_message = NULL, next_retry_at = NULL, finished_at = NULL ' +
          'WHERE lock_key = ? AND status = ? AND started_at = ?',
      )
      .run('running', attempt + 1, startedAt, lockKey, 'running', row.started_at) as {
      changes: number;
    };
    if (reclaimed.changes === 1) {
      return { attempt: attempt + 1 };
    }
    return { skipped: 'already_running', row };
  }
  if (row.status === 'failed') {
    if (attempt >= options.maxAttempts) {
      return { skipped: 'retries_exhausted', row };
    }
    if (row.next_retry_at !== null && Date.parse(row.next_retry_at) > now.getTime()) {
      return { skipped: 'awaiting_retry', row };
    }
    const retried = db.$client
      .prepare(
        'UPDATE job_runs SET status = ?, attempt = ?, started_at = ?, ' +
          'error_message = NULL, next_retry_at = NULL, finished_at = NULL ' +
          'WHERE lock_key = ? AND status = ? AND attempt = ?',
      )
      .run('running', attempt + 1, startedAt, lockKey, 'failed', attempt) as {
      changes: number;
    };
    if (retried.changes === 1) {
      return { attempt: attempt + 1 };
    }
    return { skipped: 'already_running', row };
  }
  // Unknown status: never run blindly; surface as already-running.
  return { skipped: 'already_running', row };
}

function finishRun(
  db: AppDatabase,
  lockKey: string,
  status: 'completed' | 'failed',
  finishedAt: string,
  errorMessage: string | null,
  nextRetryAt: string | null,
): void {
  db.$client
    .prepare(
      'UPDATE job_runs SET status = ?, finished_at = ?, error_message = ?, next_retry_at = ? ' +
        'WHERE lock_key = ?',
    )
    .run(status, finishedAt, errorMessage, nextRetryAt, lockKey);
}

export interface Runner {
  runJobNow: (
    jobName: JobName,
    workspaceId: string,
    options?: RunJobOptions,
  ) => Promise<JobRunResult>;
}

export function createRunner(
  db: AppDatabase,
  options: RunnerOptions = {},
): Runner {
  const clock = options.clock ?? systemClock;
  const staleLockMinutes = options.staleLockMinutes ?? DEFAULT_STALE_LOCK_MINUTES;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const backoff = options.retryBackoffMinutes ?? RETRY_BACKOFF_MINUTES;
  // Default webhook emitter: decrypts P7-encrypted (`wh1.`) secrets
  // before HMAC signing, through P4's secretResolver hook. The key is
  // resolved LAZILY on first use (and then cached) so a worker with
  // no webhook subscriptions — or no key configured — still starts
  // and runs; a missing key only fails the individual emission, which
  // the P4 dispatcher logs as alert.webhook_failed.
  const defaultWebhookEmitter: AlertWebhookEmitter = (() => {
    let resolver: ReturnType<typeof createWebhookSecretResolver> | undefined;
    return (dbHandle, wsId, event, data) => {
      resolver ??= createWebhookSecretResolver();
      return emitWebhookEvent(dbHandle, wsId, event, data, {
        secretResolver: resolver,
      });
    };
  })();

  const runJobNow = async (
    jobName: JobName,
    workspaceId: string,
    runOptions: RunJobOptions = {},
  ): Promise<JobRunResult> => {
    const now = runOptions.now ?? clock.now();
    const handler: JobHandler = JOB_HANDLERS[jobName];
    const startedAt = toIso(now);

    // A workspace that does not exist cannot hold job_runs or
    // activity rows (foreign keys). Report the failure, write nothing.
    const workspace = readWorkspace(db, workspaceId);
    if (workspace === null) {
      return {
        jobName,
        workspaceId,
        status: 'failed',
        skipReason: 'workspace_not_found',
        attempt: 0,
        lockKey: '',
        error: `workspace not found: ${workspaceId}`,
        startedAt,
        finishedAt: startedAt,
      };
    }

    const window: JobWindow | null = handler.windowFor(db, workspace, now, runOptions.period);
    if (window === null) {
      // No work for this cadence (e.g. goal-check with no goals of the
      // requested period). Logged, but no job_runs row is claimed.
      logActivity(db, {
        workspaceId,
        actorType: 'autonomous_worker',
        actorId: 'worker',
        action: 'worker.job_skipped',
        status: 'success',
        summary: `${jobName} skipped: no matching work for this run`,
        metadata: { job_name: jobName },
      });
      return {
        jobName,
        workspaceId,
        status: 'skipped',
        skipReason: 'no_matching_goals',
        attempt: 0,
        lockKey: '',
        startedAt,
        finishedAt: startedAt,
      };
    }
    const lockKey = `${jobName}:${workspaceId}:${window.key}`;

    const claim = claimWindow(db, jobName, workspaceId, lockKey, now, {
      staleLockMinutes,
      maxAttempts,
    });
    if ('skipped' in claim) {
      logActivity(db, {
        workspaceId,
        actorType: 'autonomous_worker',
        actorId: 'worker',
        action: 'worker.job_skipped',
        status: 'success',
        summary: `${jobName} skipped (${claim.skipped}) for window ${window.key}`,
        metadata: { job_name: jobName, lock_key: lockKey, reason: claim.skipped },
      });
      return {
        jobName,
        workspaceId,
        status: 'skipped',
        skipReason: claim.skipped,
        attempt: claim.row.attempt ?? 1,
        lockKey,
        startedAt,
        finishedAt: startedAt,
      };
    }

    logActivity(db, {
      workspaceId,
      actorType: 'autonomous_worker',
      actorId: 'worker',
      action: 'worker.job_started',
      status: 'success',
      summary: `${jobName} started (attempt ${claim.attempt}, window ${window.key})`,
      metadata: { job_name: jobName, lock_key: lockKey, attempt: claim.attempt },
    });

    try {
      const summary = await handler.run(db, workspace, window, {
        now,
        clock,
        gemini: runOptions.gemini,
        mailTransport: runOptions.mailTransport,
        browserFactory: runOptions.browserFactory,
        emailSender: runOptions.emailSender,
        webhookEmitter: runOptions.webhookEmitter ?? defaultWebhookEmitter,
        email: runOptions.email,
        pdfDir: runOptions.pdfDir,
      });
      const finishedAt = toIso(clock.now());
      finishRun(db, lockKey, 'completed', finishedAt, null, null);
      logActivity(db, {
        workspaceId,
        actorType: 'autonomous_worker',
        actorId: 'worker',
        action: 'worker.job_completed',
        status: 'success',
        summary: `${jobName} completed (attempt ${claim.attempt}, window ${window.key})`,
        metadata: { job_name: jobName, lock_key: lockKey, attempt: claim.attempt, ...summary },
      });
      return {
        jobName,
        workspaceId,
        status: 'completed',
        attempt: claim.attempt,
        lockKey,
        summary,
        startedAt,
        finishedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const finishedAt = toIso(clock.now());
      const backoffIndex = claim.attempt - 1;
      const backoffMinutes = backoff[backoffIndex];
      const nextRetryAt =
        claim.attempt < maxAttempts && backoffMinutes !== undefined
          ? toIso(addMinutes(now, backoffMinutes))
          : null;
      finishRun(db, lockKey, 'failed', finishedAt, message, nextRetryAt);
      logActivity(db, {
        workspaceId,
        actorType: 'autonomous_worker',
        actorId: 'worker',
        action: 'worker.job_failed',
        status: 'failed',
        summary: `${jobName} failed (attempt ${claim.attempt}, window ${window.key}): ${message}`,
        metadata: {
          job_name: jobName,
          lock_key: lockKey,
          attempt: claim.attempt,
          next_retry_at: nextRetryAt,
        },
      });
      return {
        jobName,
        workspaceId,
        status: 'failed',
        attempt: claim.attempt,
        lockKey,
        error: message,
        startedAt,
        finishedAt,
      };
    }
  };

  return { runJobNow };
}

/**
 * One-shot entrypoint matching the plan's public interface
 * (runJobNow(jobName, workspaceId)). Creates a default runner; callers
 * that need an injected clock use createRunner instead.
 */
export async function runJobNow(
  db: AppDatabase,
  jobName: JobName,
  workspaceId: string,
  options: RunJobOptions & RunnerOptions = {},
): Promise<JobRunResult> {
  const runner = createRunner(db, options);
  return runner.runJobNow(jobName, workspaceId, options);
}

/** Re-exported for tests that drive time directly. */
export { FixedClock };
