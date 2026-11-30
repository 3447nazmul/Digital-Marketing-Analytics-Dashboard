/**
 * Worker entrypoint (P9, plan section 4).
 *
 * `startWorker` opens the default database (DMAD_DATABASE_PATH or
 * data/dashboard.db), applies migrations, and starts the interval
 * scheduler. Every minute the scheduler evaluates each job schedule
 * per workspace in that workspace's timezone and runs due jobs through
 * the runner (locks, retries, activity logging). PDF renders are
 * serialized by the runner's per-window locks; the Playwright factory
 * itself opens one browser per render and closes it (P6).
 *
 * Production scheduler wiring: the built-in interval scheduler needs
 * no new dependency. To use node-cron instead, install it (REQUIRED-DEPS
 * in the P9 build notes) and pass scheduler: 'node-cron' — the adapter
 * throws a named error while the package is absent.
 *
 * No secrets are read here beyond what P5/P6 already read from the
 * environment (GEMINI_API_KEY, SMTP_*). The worker never spends money,
 * edits campaigns, or messages clients (R14–R16).
 */
import { fileURLToPath } from 'node:url';
import {
  closeDatabase,
  getDb,
  runMigrations,
  type AppDatabase,
} from '@dmad/core';
import { systemClock, type Clock } from './clock';
import { JOB_SCHEDULES } from './jobs/index';
import { createRunner, type Runner, type RunJobOptions } from './runner';
import {
  createIntervalScheduler,
  createNodeCronScheduler,
  matchesCron,
  type SchedulerPort,
} from './scheduler';

export interface StartWorkerOptions {
  /** Database handle (tests inject a temp db); defaults to getDb(). */
  db?: AppDatabase;
  /** Run migrations on boot (default true; tests use pre-migrated dbs). */
  migrate?: boolean;
  clock?: Clock;
  /** 'interval' (default, dependency-free) or 'node-cron'. */
  scheduler?: 'interval' | 'node-cron';
  /** Tick interval in ms for the interval scheduler (default 60_000). */
  tickMs?: number;
  /** Runner/job defaults applied to every scheduled run. */
  jobDefaults?: RunJobOptions;
}

export interface WorkerHandle {
  stop: () => void;
  /** Evaluate all schedules for `now` (used by the tick loop and tests). */
  runDue: (now: Date) => Promise<void>;
  db: AppDatabase;
  runner: Runner;
  scheduler: SchedulerPort;
}

/** All workspace ids + timezones, for per-workspace schedule evaluation. */
function listWorkspaces(db: AppDatabase): { id: string; timezone: string }[] {
  const rows = db.$client
    .prepare('SELECT id, timezone FROM workspaces')
    .all() as { id: string; timezone: unknown }[];
  return rows.map((row) => ({
    id: String(row.id),
    timezone: typeof row.timezone === 'string' ? row.timezone : 'UTC',
  }));
}

export function startWorker(options: StartWorkerOptions = {}): WorkerHandle {
  const db = options.db ?? getDb();
  if (options.migrate !== false && options.db === undefined) {
    runMigrations(db);
  }
  const clock = options.clock ?? systemClock;
  const runner = createRunner(db, { clock });
  const jobDefaults = options.jobDefaults ?? {};

  const runDue = async (now: Date): Promise<void> => {
    for (const workspace of listWorkspaces(db)) {
      // The workspace may have been deleted between listing and running;
      // runJobNow reports workspace_not_found without writing rows.
      for (const schedule of JOB_SCHEDULES) {
        if (!matchesCron(schedule.cronExpression, now, workspace.timezone)) {
          continue;
        }
        await runner.runJobNow(schedule.jobName, workspace.id, {
          ...jobDefaults,
          now,
          period: schedule.period,
        });
      }
    }
  };

  const scheduler =
    options.scheduler === 'node-cron'
      ? createNodeCronScheduler()
      : createIntervalScheduler({ clock, tickMs: options.tickMs });
  if (options.scheduler === 'node-cron') {
    scheduler.schedule({
      name: 'worker-tick',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: (now) => runDue(now),
    });
  } else {
    const interval = scheduler as ReturnType<typeof createIntervalScheduler>;
    interval.schedule({
      name: 'worker-tick',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: (now) => runDue(now),
    });
    interval.start();
  }

  let stopped = false;
  const stop = (): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    scheduler.stopAll();
    if (options.db === undefined) {
      closeDatabase(db);
    }
  };

  return { stop, runDue, db, runner, scheduler };
}

function isMainModule(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) {
    return false;
  }
  return fileURLToPath(import.meta.url) === invoked;
}

/** CLI: run the worker process until SIGINT/SIGTERM. */
if (isMainModule()) {
  const handle = startWorker();
  const shutdown = (): void => {
    handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log('DMAD worker started (interval scheduler, 60s tick).');
}

export { createRunner, runJobNow } from './runner';
export type { JobRunResult, RunJobOptions } from './runner';
export type { JobName } from './jobs/types';
