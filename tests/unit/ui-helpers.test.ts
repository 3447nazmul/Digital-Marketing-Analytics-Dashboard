/**
 * Unit tests for the P8 pure URL/date helpers (no imports at all —
 * safe anywhere, including client components).
 */
import { describe, expect, it } from 'vitest';
import {
  addDays,
  isValidCalendarDate,
  parseRangeParams,
  slugify,
  todayIso,
  workspaceHref,
} from '../../apps/web/src/app/helpers';

describe('isValidCalendarDate', () => {
  it('accepts real calendar dates', () => {
    expect(isValidCalendarDate('2026-02-28')).toBe(true);
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2026-11-29')).toBe(true);
  });

  it('rejects impossible dates and wrong shapes', () => {
    expect(isValidCalendarDate('2026-02-29')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);
    expect(isValidCalendarDate('2026-00-10')).toBe(false);
    expect(isValidCalendarDate('2026-04-31')).toBe(false);
    expect(isValidCalendarDate('2026-1-5')).toBe(false);
    expect(isValidCalendarDate('not-a-date')).toBe(false);
    expect(isValidCalendarDate('')).toBe(false);
  });
});

describe('slugify', () => {
  it('lowercases, hyphenates, and trims', () => {
    expect(slugify('Acme Test')).toBe('acme-test');
    expect(slugify('  Café & Bakery! ')).toBe('caf-bakery');
    expect(slugify('a--b__c')).toBe('a-b-c');
  });

  it('falls back to "workspace" when nothing slug-safe remains', () => {
    expect(slugify('!!!')).toBe('workspace');
    expect(slugify('')).toBe('workspace');
  });
});

describe('workspaceHref', () => {
  it('appends the workspace param, preserving an existing query', () => {
    expect(workspaceHref('/', 'ws-1')).toBe('/?workspace=ws-1');
    expect(workspaceHref('/goals?start_date=2026-01-01', 'ws-1')).toBe(
      '/goals?start_date=2026-01-01&workspace=ws-1',
    );
  });

  it('returns the path unchanged without a workspace', () => {
    expect(workspaceHref('/goals', null)).toBe('/goals');
  });
});

describe('parseRangeParams', () => {
  it('parses a valid pair and the first value of an array pair', () => {
    expect(
      parseRangeParams({ start_date: '2026-10-01', end_date: '2026-10-31' }),
    ).toEqual({ startDate: '2026-10-01', endDate: '2026-10-31' });
    expect(
      parseRangeParams({
        start_date: ['2026-10-01', '2026-10-02'],
        end_date: ['2026-10-31'],
      }),
    ).toEqual({ startDate: '2026-10-01', endDate: '2026-10-31' });
  });

  it('returns null for missing, invalid, or inverted ranges', () => {
    expect(parseRangeParams({})).toBeNull();
    expect(parseRangeParams({ start_date: '2026-10-01' })).toBeNull();
    expect(
      parseRangeParams({ start_date: '2026-02-29', end_date: '2026-03-01' }),
    ).toBeNull();
    expect(
      parseRangeParams({ start_date: '2026-10-31', end_date: '2026-10-01' }),
    ).toBeNull();
  });
});

describe('addDays', () => {
  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-10-15', -6)).toBe('2026-10-09');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
  });
});

describe('todayIso', () => {
  it('returns a valid YYYY-MM-DD date', () => {
    expect(todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(isValidCalendarDate(todayIso())).toBe(true);
  });
});
