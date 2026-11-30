/**
 * Pure URL/date helpers shared by server and client code (P8).
 * No imports: safe to use from client components.
 */

/** Strict YYYY-MM-DD calendar check (mirrors the frozen isoDateSchema). */
export function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parts = value.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** Turn a workspace name into a URL slug: "Acme Test" -> "acme-test". */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'workspace' : slug;
}

/** Today's date (server local time) as YYYY-MM-DD, for default date inputs. */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Append (or replace) the workspace query param on an app path. */
export function workspaceHref(path: string, workspaceId: string | null): string {
  if (workspaceId === null) {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}workspace=${encodeURIComponent(workspaceId)}`;
}

/** Parse ?start_date/&end_date= params; null when absent or invalid. */
export function parseRangeParams(params: {
  start_date?: string | string[];
  end_date?: string | string[];
}): { startDate: string; endDate: string } | null {
  const start = Array.isArray(params.start_date)
    ? params.start_date[0]
    : params.start_date;
  const end = Array.isArray(params.end_date)
    ? params.end_date[0]
    : params.end_date;
  if (start === undefined || end === undefined) {
    return null;
  }
  if (!isValidCalendarDate(start) || !isValidCalendarDate(end)) {
    return null;
  }
  if (start > end) {
    return null;
  }
  return { startDate: start, endDate: end };
}

/** Add whole days to a YYYY-MM-DD date (UTC, no rollover surprises). */
export function addDays(date: string, days: number): string {
  const parts = date.split('-').map(Number);
  const ms = Date.UTC(parts[0] ?? 1970, (parts[1] ?? 1) - 1, parts[2] ?? 1);
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}
