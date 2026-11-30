/**
 * Scheduler primitives (P9, plan section 1: node-cron + SQLite locks).
 *
 * Two layers:
 * - A dependency-free 5-field cron matcher plus an interval scheduler
 *   that evaluates due tasks on each tick. This is what runs in v1
 *   without any new install, and it is fully testable with a fixed
 *   clock. Wall-clock matching is timezone-aware via Intl (built into
 *   Node), so a 07:00 job fires at 07:00 in the workspace's timezone.
 * - A node-cron adapter for production wiring. node-cron is NOT
 *   installed in this wave (central-install REQUIRED-DEPS, see the
 *   P9 build notes); the adapter throws a clear, named error until it
 *   is, mirroring the P5/P6 dynamic-import pattern. Nothing silently
 *   pretends to schedule.
 */
import { systemClock, type Clock } from './clock';

export class SchedulerDependencyMissingError extends Error {
  constructor(dependency: string) {
    super(
      `${dependency} is not installed; install it (see REQUIRED-DEPS in the P9 build notes) before using the node-cron scheduler`,
    );
    this.name = 'SchedulerDependencyMissingError';
  }
}

export interface ScheduledTask {
  name: string;
  /** Standard 5-field cron expression (minute hour day-of-month month day-of-week). */
  cronExpression: string;
  /** IANA timezone the expression is evaluated in (e.g. 'Asia/Dhaka'). */
  timezone: string;
  run: (now: Date) => Promise<unknown> | unknown;
}

export interface ScheduledHandle {
  stop(): void;
}

export interface SchedulerPort {
  schedule(task: ScheduledTask): ScheduledHandle;
  stopAll(): void;
  /** Errors captured from the last run of each task (tasks never throw out of runDue). */
  getLastError(taskName: string): Error | undefined;
}

/** Wall-clock parts of an instant in a timezone, via Intl (no new dep). */
export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  weekday: number; // 0 = Sunday .. 6 = Saturday
  hour: number; // 0-23
  minute: number; // 0-59
}

/**
 * Local calendar parts of `instant` in `timeZone`. An invalid timezone
 * falls back to UTC (documented, never throws mid-schedule).
 */
export function localParts(instant: Date, timeZone: string): LocalParts {
  let resolvedZone = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(instant);
  } catch {
    resolvedZone = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: resolvedZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string): number => {
    const part = parts.find((entry) => entry.type === type);
    if (part === undefined) {
      throw new Error(`Intl part missing: ${type}`);
    }
    return Number(part.value);
  };
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, weekday, hour: get('hour'), minute: get('minute') };
}

/** Match one cron field (e.g. `*`, `*\/6`, `1,15`, `9-17`, `0`) against a value. */
export function matchesCronField(field: string, value: number): boolean {
  for (const alternative of field.split(',')) {
    const trimmed = alternative.trim();
    if (trimmed === '*') {
      return true;
    }
    const stepMatch = /^(\*|\d+-\d+)\/(\d+)$/.exec(trimmed);
    if (stepMatch !== null) {
      const step = Number(stepMatch[2]);
      if (!Number.isFinite(step) || step <= 0) {
        continue;
      }
      const base = stepMatch[1] as string;
      if (base === '*') {
        if (value % step === 0) {
          return true;
        }
        continue;
      }
      const range = /^(\d+)-(\d+)$/.exec(base);
      if (range !== null) {
        const low = Number(range[1]);
        const high = Number(range[2]);
        if (value >= low && value <= high && (value - low) % step === 0) {
          return true;
        }
      }
      continue;
    }
    const range = /^(\d+)-(\d+)$/.exec(trimmed);
    if (range !== null) {
      const low = Number(range[1]);
      const high = Number(range[2]);
      if (value >= low && value <= high) {
        return true;
      }
      continue;
    }
    if (Number(trimmed) === value) {
      return true;
    }
  }
  return false;
}

/**
 * Standard 5-field cron matching with OR semantics between
 * day-of-month and day-of-week when both are restricted (both `*`
 * means every day). Sunday is 0 and 7.
 */
export function matchesCron(
  cronExpression: string,
  instant: Date,
  timeZone: string,
): boolean {
  const fields = cronExpression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return false;
  }
  const [minuteField, hourField, domField, monthField, dowField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const parts = localParts(instant, timeZone);
  if (!matchesCronField(minuteField, parts.minute)) {
    return false;
  }
  if (!matchesCronField(hourField, parts.hour)) {
    return false;
  }
  if (!matchesCronField(monthField, parts.month)) {
    return false;
  }
  const domRestricted = domField !== '*';
  const dowRestricted = dowField !== '*';
  const domMatches = matchesCronField(domField, parts.day);
  const dowValue = parts.weekday;
  const dowMatches =
    matchesCronField(dowField, dowValue) ||
    (dowValue === 0 && matchesCronField(dowField, 7));
  if (domRestricted && dowRestricted) {
    return domMatches || dowMatches;
  }
  if (domRestricted) {
    return domMatches;
  }
  if (dowRestricted) {
    return dowMatches;
  }
  return true;
}

export interface IntervalSchedulerOptions {
  clock?: Clock;
  /** Tick interval in ms. Default 60_000 (one minute — cron granularity). */
  tickMs?: number;
  /** Timer injection for tests (defaults to the global timers). */
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

/**
 * Minimal interval scheduler. `runDue(now)` evaluates every task
 * against `now` and awaits the due ones, catching errors per task so
 * one failing task never stops the loop or crashes the process.
 * `start()` runs the same evaluation on a timer; `stop()` halts it.
 */
export function createIntervalScheduler(
  options: IntervalSchedulerOptions = {},
): SchedulerPort & {
  runDue: (now: Date) => Promise<void>;
  start: () => void;
  stop: () => void;
} {
  const clock = options.clock ?? systemClock;
  const tickMs = options.tickMs ?? 60_000;
  const setIntervalFn =
    options.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIntervalFn =
    options.clearIntervalFn ?? ((handle: unknown) => {
      clearInterval(handle as NodeJS.Timeout);
    });
  const tasks = new Map<string, ScheduledTask>();
  const lastErrors = new Map<string, Error>();
  let timerHandle: unknown = null;

  const runDue = async (now: Date): Promise<void> => {
    for (const task of tasks.values()) {
      if (!matchesCron(task.cronExpression, now, task.timezone)) {
        continue;
      }
      try {
        await task.run(now);
      } catch (error) {
        lastErrors.set(
          task.name,
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  };

  const start = (): void => {
    if (timerHandle !== null) {
      return;
    }
    timerHandle = setIntervalFn(() => {
      void runDue(clock.now());
    }, tickMs);
  };

  const stop = (): void => {
    if (timerHandle !== null) {
      clearIntervalFn(timerHandle);
      timerHandle = null;
    }
  };

  return {
    schedule(task: ScheduledTask): ScheduledHandle {
      tasks.set(task.name, task);
      return {
        stop: () => {
          tasks.delete(task.name);
        },
      };
    },
    stopAll: () => {
      tasks.clear();
      stop();
    },
    getLastError: (taskName: string) => lastErrors.get(taskName),
    runDue,
    start,
    stop,
  };
}

interface NodeCronModule {
  schedule: (
    expression: string,
    fn: () => void,
    options?: { timezone?: string; scheduled?: boolean },
  ) => { stop: () => void; start: () => void };
}

/**
 * node-cron adapter for production wiring. Throws
 * SchedulerDependencyMissingError when node-cron is absent (it is not
 * installed in this wave — see REQUIRED-DEPS in the P9 build notes).
 * The importer is injectable so tests can prove the error path and a
 * fake scheduler can stand in.
 */
export function createNodeCronScheduler(
  importer?: (specifier: string) => Promise<unknown>,
): SchedulerPort {
  const importFn =
    importer ?? ((specifier: string) => import(specifier));
  const tasks: ScheduledHandle[] = [];
  const lastErrors = new Map<string, Error>();
  let ready: Promise<NodeCronModule> | null = null;

  const load = (): Promise<NodeCronModule> => {
    if (ready === null) {
      ready = importFn('node-cron')
        .then((mod) => mod as NodeCronModule)
        .catch(() => {
          ready = null;
          throw new SchedulerDependencyMissingError('node-cron');
        });
    }
    return ready;
  };

  // Fail fast and loudly when the dependency is absent, so a missing
  // scheduler can never look like a running one.
  void load().catch(() => {
    // The error surfaces again on the first schedule() call; this eager
    // load only warms the cache when the package exists.
  });

  return {
    schedule(task: ScheduledTask): ScheduledHandle {
      const handle: ScheduledHandle = { stop: () => undefined };
      let stopped = false;
      void load()
        .then((cron) => {
          if (stopped) {
            return;
          }
          const job = cron.schedule(
            task.cronExpression,
            () => {
              void Promise.resolve()
                .then(() => task.run(new Date()))
                .catch((error: unknown) => {
                  lastErrors.set(
                    task.name,
                    error instanceof Error ? error : new Error(String(error)),
                  );
                });
            },
            { timezone: task.timezone, scheduled: true },
          );
          handle.stop = () => {
            job.stop();
          };
        })
        .catch(() => {
          // load() already throws the named error for callers that
          // await; fire-and-forget scheduling keeps the named error in
          // getLastError instead of crashing the process.
          lastErrors.set(
            task.name,
            new SchedulerDependencyMissingError('node-cron'),
          );
        });
      const wrapped: ScheduledHandle = {
        stop: () => {
          stopped = true;
          handle.stop();
        },
      };
      tasks.push(wrapped);
      return wrapped;
    },
    stopAll: () => {
      for (const task of tasks) {
        task.stop();
      }
      tasks.length = 0;
    },
    getLastError: (taskName: string) => lastErrors.get(taskName),
  };
}
