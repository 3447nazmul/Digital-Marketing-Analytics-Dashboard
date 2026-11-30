/**
 * Scheduler tests (P9): cron matching, timezone-aware evaluation,
 * interval loop behaviour, and the node-cron missing-dependency error.
 */
import { describe, expect, it } from 'vitest';
import {
  createIntervalScheduler,
  createNodeCronScheduler,
  localParts,
  matchesCron,
  matchesCronField,
  SchedulerDependencyMissingError,
} from '../../apps/worker/src/scheduler';
import { FixedClock } from '../../apps/worker/src/clock';

describe('matchesCronField', () => {
  it('matches * for any value', () => {
    expect(matchesCronField('*', 0)).toBe(true);
    expect(matchesCronField('*', 59)).toBe(true);
  });
  it('matches steps', () => {
    expect(matchesCronField('*/15', 30)).toBe(true);
    expect(matchesCronField('*/15', 31)).toBe(false);
    expect(matchesCronField('*/6', 6)).toBe(true);
    expect(matchesCronField('*/6', 7)).toBe(false);
    expect(matchesCronField('2-10/3', 5)).toBe(true);
    expect(matchesCronField('2-10/3', 6)).toBe(false);
  });
  it('matches lists and ranges', () => {
    expect(matchesCronField('1,15', 15)).toBe(true);
    expect(matchesCronField('1,15', 2)).toBe(false);
    expect(matchesCronField('9-17', 12)).toBe(true);
    expect(matchesCronField('9-17', 18)).toBe(false);
    expect(matchesCronField('5', 5)).toBe(true);
    expect(matchesCronField('5', 6)).toBe(false);
  });
});

describe('localParts', () => {
  it('reports wall-clock parts in the given timezone', () => {
    // 2026-11-30T01:00:00Z is 07:00 in Asia/Dhaka (UTC+6).
    const parts = localParts(new Date('2026-11-30T01:00:00Z'), 'Asia/Dhaka');
    expect(parts.hour).toBe(7);
    expect(parts.minute).toBe(0);
    expect(parts.day).toBe(30);
    expect(parts.month).toBe(11);
    expect(parts.weekday).toBe(1); // Monday
  });
  it('falls back to UTC for an invalid timezone', () => {
    const parts = localParts(new Date('2026-11-30T01:00:00Z'), 'Not/AZone');
    expect(parts.hour).toBe(1);
  });
});

describe('matchesCron', () => {
  it('matches the every-6-hours schedule only on the hour', () => {
    expect(matchesCron('0 */6 * * *', new Date('2026-11-30T06:00:00Z'), 'UTC')).toBe(true);
    expect(matchesCron('0 */6 * * *', new Date('2026-11-30T12:00:00Z'), 'UTC')).toBe(true);
    expect(matchesCron('0 */6 * * *', new Date('2026-11-30T07:00:00Z'), 'UTC')).toBe(false);
    expect(matchesCron('0 */6 * * *', new Date('2026-11-30T06:30:00Z'), 'UTC')).toBe(false);
  });
  it('evaluates 07:00 in the workspace timezone, not UTC', () => {
    expect(matchesCron('0 7 * * *', new Date('2026-11-30T01:00:00Z'), 'Asia/Dhaka')).toBe(true);
    expect(matchesCron('0 7 * * *', new Date('2026-11-30T00:00:00Z'), 'Asia/Dhaka')).toBe(false);
    expect(matchesCron('0 7 * * *', new Date('2026-11-30T07:00:00Z'), 'Asia/Dhaka')).toBe(false);
  });
  it('matches Monday-only schedules', () => {
    expect(matchesCron('0 8 * * 1', new Date('2026-11-30T08:00:00Z'), 'UTC')).toBe(true); // Monday
    expect(matchesCron('0 8 * * 1', new Date('2026-12-01T08:00:00Z'), 'UTC')).toBe(false); // Tuesday
  });
  it('treats Sunday as both 0 and 7', () => {
    const sunday = new Date('2026-11-29T08:00:00Z'); // Sunday
    expect(matchesCron('0 8 * * 0', sunday, 'UTC')).toBe(true);
    expect(matchesCron('0 8 * * 7', sunday, 'UTC')).toBe(true);
    expect(matchesCron('0 8 * * 1', sunday, 'UTC')).toBe(false);
  });
  it('uses OR semantics when day-of-month and day-of-week are both restricted', () => {
    // Monday 2026-11-30 is also the 30th; Tuesday 2026-12-01 is the 1st.
    expect(matchesCron('0 12 1 * 1', new Date('2026-11-30T12:00:00Z'), 'UTC')).toBe(true); // Monday, not 1st
    expect(matchesCron('0 12 1 * 1', new Date('2026-12-01T12:00:00Z'), 'UTC')).toBe(true); // 1st, not Monday
    expect(matchesCron('0 12 1 * 1', new Date('2026-12-02T12:00:00Z'), 'UTC')).toBe(false); // neither
  });
  it('rejects malformed expressions', () => {
    expect(matchesCron('0 7 * *', new Date(), 'UTC')).toBe(false);
    expect(matchesCron('', new Date(), 'UTC')).toBe(false);
  });
});

describe('createIntervalScheduler', () => {
  it('runs due tasks and skips the rest', async () => {
    const clock = new FixedClock('2026-11-30T06:00:00Z');
    const scheduler = createIntervalScheduler({ clock });
    const ran: string[] = [];
    scheduler.schedule({
      name: 'six-hour',
      cronExpression: '0 */6 * * *',
      timezone: 'UTC',
      run: () => {
        ran.push('six-hour');
      },
    });
    scheduler.schedule({
      name: 'seven-am',
      cronExpression: '0 7 * * *',
      timezone: 'UTC',
      run: () => {
        ran.push('seven-am');
      },
    });
    await scheduler.runDue(clock.now());
    expect(ran).toEqual(['six-hour']);
    scheduler.stopAll();
  });
  it('captures a failing task error without stopping other tasks', async () => {
    const clock = new FixedClock('2026-11-30T06:00:00Z');
    const scheduler = createIntervalScheduler({ clock });
    const ran: string[] = [];
    scheduler.schedule({
      name: 'boom',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: () => {
        throw new Error('task exploded');
      },
    });
    scheduler.schedule({
      name: 'ok',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: () => {
        ran.push('ok');
      },
    });
    await scheduler.runDue(clock.now());
    expect(ran).toEqual(['ok']);
    expect(scheduler.getLastError('boom')?.message).toBe('task exploded');
    scheduler.stopAll();
  });
  it('stopping a handle removes the task', async () => {
    const clock = new FixedClock('2026-11-30T06:00:00Z');
    const scheduler = createIntervalScheduler({ clock });
    let runs = 0;
    const handle = scheduler.schedule({
      name: 'once',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: () => {
        runs += 1;
      },
    });
    handle.stop();
    await scheduler.runDue(clock.now());
    expect(runs).toBe(0);
    scheduler.stopAll();
  });
});

describe('createNodeCronScheduler', () => {
  it('records a named missing-dependency error when node-cron is absent', async () => {
    const scheduler = createNodeCronScheduler(async () => {
      throw new Error("Cannot find module 'node-cron'");
    });
    scheduler.schedule({
      name: 'tick',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      run: () => undefined,
    });
    // The adapter loads the dependency asynchronously; poll briefly.
    for (let i = 0; i < 20; i += 1) {
      if (scheduler.getLastError('tick') !== undefined) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const error = scheduler.getLastError('tick');
    expect(error).toBeInstanceOf(SchedulerDependencyMissingError);
    expect(error?.message).toContain('node-cron');
    scheduler.stopAll();
  });
});
