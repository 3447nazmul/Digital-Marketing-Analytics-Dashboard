/**
 * Shared page context for dashboard pages (P8, server-only).
 * Resolves the workspace, the visible date range, and the brand
 * theme in one place so every page agrees on all three.
 */
import type { DataMode, DateRange } from '@dmad/core';
import { resolveBrandTheme, type ResolvedBrandTheme } from '../lib/brand';
import { parseRangeParams } from './helpers';
import {
  defaultDateRange,
  ensureDb,
  resolveWorkspace,
  type WorkspaceRow,
} from './workspace-data';

export type SearchParams = Record<string, string | string[] | undefined>;

export interface PageContext {
  workspace: WorkspaceRow;
  workspaces: WorkspaceRow[];
  range: DateRange;
  dataMode: DataMode;
  theme: ResolvedBrandTheme;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

/**
 * Load the context for a dashboard page. Returns null when no
 * workspace exists yet (the page renders the empty state instead).
 */
export function loadPageContext(searchParams: SearchParams): PageContext | null {
  const db = ensureDb();
  const { workspace, workspaces } = resolveWorkspace(
    db,
    firstParam(searchParams.workspace),
  );
  if (workspace === null) {
    return null;
  }
  const requested = parseRangeParams({
    start_date: searchParams.start_date,
    end_date: searchParams.end_date,
  });
  const fallback = defaultDateRange(db, workspace.id);
  const range: DateRange =
    requested === null
      ? { start_date: fallback.startDate, end_date: fallback.endDate }
      : { start_date: requested.startDate, end_date: requested.endDate };
  return {
    workspace,
    workspaces,
    range,
    dataMode: workspace.isDemo === 1 ? 'demo' : 'real',
    theme: resolveBrandTheme(workspace),
  };
}
