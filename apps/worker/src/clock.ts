/**
 * Clock abstraction (P9).
 *
 * Production code reads the system clock; tests inject a fixed clock
 * they can advance, so schedule matching, retry backoff, and stale-lock
 * reclamation are deterministic. No new dependency: the system clock is
 * the built-in Date.
 */
export interface Clock {
  now(): Date;
}

/** The real clock. */
export const systemClock: Clock = {
  now: () => new Date(),
};

/**
 * A manually advanced clock for tests. Starts at `start` and only moves
 * when `advance` is called, so a test controls time exactly.
 */
export class FixedClock implements Clock {
  private current: Date;

  constructor(start: Date | string) {
    this.current = typeof start === 'string' ? new Date(start) : new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  /** Move the clock forward by `ms` milliseconds. */
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  /** Jump the clock to an exact instant. */
  set(instant: Date | string): void {
    this.current = typeof instant === 'string' ? new Date(instant) : new Date(instant);
  }
}
