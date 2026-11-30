/**
 * Goal-check job (P9, plan section 4 + P4 decision 2).
 *
 * Goals are range-driven: the scheduler passes the window matching the
 * goal's cadence. evaluateGoals (frozen P4 contract) evaluates every
 * active goal over the supplied range, so a run only fires when the
 * workspace has at least one active goal of the requested period —
 * otherwise the run is skipped with no lock row claimed. Alerts are
 * range-scoped and duplicate-suppressed per range by the dispatcher,
 * so a goal breaching across cadences yields one alert per range, each
 * labelled with its exact dates.
 *
 * Default period is 'daily': the every-6-hours schedule evaluates the
 * daily window; the weekly (Monday) and monthly (1st) schedules pass
 * their own period.
 */
import {
  evaluateGoals,
  type AppDatabase,
} from '@dmad/core';
import {
  activeGoalPeriods,
  firstOfMonth,
  isoWeekBounds,
  localDateString,
} from './shared';
import type { GoalPeriod, JobHandler, JobWindow } from './types';
import type { WorkspaceRow } from './shared';

function windowForPeriod(
  workspace: WorkspaceRow,
  now: Date,
  period: GoalPeriod,
): JobWindow {
  const today = localDateString(now, workspace.timezone);
  if (period === 'daily') {
    return { key: `daily:${today}`, startDate: today, endDate: today };
  }
  if (period === 'weekly') {
    const { monday } = isoWeekBounds(today);
    return { key: `weekly:${monday}..${today}`, startDate: monday, endDate: today };
  }
  const first = firstOfMonth(today);
  return { key: `monthly:${first}..${today}`, startDate: first, endDate: today };
}

export const goalCheckJob: JobHandler = {
  windowFor(db, workspace, now, period = 'daily') {
    const periods = activeGoalPeriods(db, workspace.id);
    if (!periods.has(period)) {
      return null;
    }
    return windowForPeriod(workspace, now, period);
  },
  async run(db, workspace, window, ctx) {
    const result = await evaluateGoals(
      db,
      workspace.id,
      { start_date: window.startDate, end_date: window.endDate },
      {
        actorType: 'autonomous_worker',
        actorId: 'worker',
        emailSender: ctx.emailSender,
        webhookEmitter: ctx.webhookEmitter,
      },
    );
    return {
      goals_evaluated: result.evaluated,
      alerts_created: result.created.length,
      duplicates_skipped: result.duplicatesSkipped.length,
      goals_skipped_no_data: result.skipped.length,
      window: `${window.startDate}..${window.endDate}`,
    };
  },
};
