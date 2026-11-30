/**
 * Unit tests for the P8 server-side workspace data access
 * (workspace-data.ts) and page context resolution (page-context.ts).
 * Runs against a scratch database file — never the real dashboard DB.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { users, workspaces } from '@dmad/core';
import {
  defaultDateRange,
  ensureDb,
  ensureLocalOwner,
  listWorkspaces,
  readWorkspaceBySlug,
  resolveWorkspace,
  type WorkspaceRow,
} from '../../apps/web/src/app/workspace-data';
import { loadPageContext } from '../../apps/web/src/app/page-context';
import { todayIso } from '../../apps/web/src/app/helpers';

const scratchDir = mkdtempSync(join(tmpdir(), 'dmad-ui-workspace-'));
const scratchDb = join(scratchDir, 'ui-workspace.db');

describe('workspace-data (scratch database)', () => {
  let db: ReturnType<typeof ensureDb>;
  let ownerId: string;
  let realId: string;
  let demoId: string;

  beforeAll(() => {
    process.env.DMAD_DATABASE_PATH = scratchDb;
    db = ensureDb();
    ownerId = ensureLocalOwner(db);
    const real = db
      .insert(workspaces)
      .values({
        ownerId,
        name: 'Acme Real',
        slug: 'acme-real',
        isDemo: 0,
        currency: 'USD',
        timezone: 'UTC',
      })
      .returning({ id: workspaces.id })
      .get();
    realId = real.id;
    const demo = db
      .insert(workspaces)
      .values({
        ownerId,
        name: 'Demo Bakery',
        slug: 'demo-bakery',
        isDemo: 1,
        currency: 'USD',
        timezone: 'UTC',
      })
      .returning({ id: workspaces.id })
      .get();
    demoId = demo.id;
  });

  afterAll(() => {
    rmSync(scratchDir, { recursive: true, force: true });
  });

  it('creates exactly one local placeholder owner, reused on repeat calls', () => {
    expect(ensureLocalOwner(db)).toBe(ownerId);
    const owners = db
      .select()
      .from(users)
      .all()
      .filter((user) => user.role === 'owner');
    expect(owners).toHaveLength(1);
  });

  it('lists workspaces oldest first', () => {
    const rows = listWorkspaces(db);
    expect(rows.map((row) => row.id)).toEqual([realId, demoId]);
  });

  it('resolves the requested workspace, and falls back deterministically', () => {
    expect(resolveWorkspace(db, demoId).workspace?.id).toBe(demoId);
    expect(resolveWorkspace(db, 'missing-id').workspace?.id).toBe(realId);
    expect(resolveWorkspace(db, undefined).workspace?.id).toBe(realId);
  });

  it('finds a workspace by slug, or null', () => {
    expect(readWorkspaceBySlug(db, 'demo-bakery')?.id).toBe(demoId);
    expect(readWorkspaceBySlug(db, 'no-such-slug')).toBeNull();
  });

  it('defaults to 30 days ending today when a workspace has no metrics', () => {
    const range = defaultDateRange(db, realId);
    expect(range.endDate).toBe(todayIso());
    expect(range.startDate).toBe(
      new Date(Date.parse(todayIso()) - 29 * 86_400_000)
        .toISOString()
        .slice(0, 10),
    );
  });

  it('loadPageContext resolves workspace, range, demo mode, and theme', () => {
    const ctx = loadPageContext({
      workspace: demoId,
      start_date: '2026-10-01',
      end_date: '2026-10-31',
    });
    expect(ctx).not.toBeNull();
    expect(ctx?.workspace.id).toBe(demoId);
    expect(ctx?.range).toEqual({
      start_date: '2026-10-01',
      end_date: '2026-10-31',
    });
    expect(ctx?.dataMode).toBe('demo');
    expect(ctx?.theme.primary).toBeTruthy();
    expect(ctx?.theme.accent).toBeTruthy();
  });

  it('loadPageContext falls back to the default range for bad params', () => {
    const ctx = loadPageContext({
      workspace: realId,
      start_date: '2026-02-29',
      end_date: '2026-03-01',
    });
    expect(ctx?.range.end_date).toBe(todayIso());
    expect(ctx?.dataMode).toBe('real');
  });

  it('keeps the WorkspaceRow shape the pages rely on', () => {
    const row: WorkspaceRow | null = readWorkspaceBySlug(db, 'acme-real');
    expect(row?.isDemo).toBe(0);
    expect(row?.currency).toBe('USD');
    expect(row?.brandLogoUrl).toBeNull();
  });

  it('loadPageContext returns null when no workspace exists', () => {
    db.delete(workspaces).run();
    try {
      expect(loadPageContext({})).toBeNull();
    } finally {
      db.insert(workspaces)
        .values({
          id: realId,
          ownerId,
          name: 'Acme Real',
          slug: 'acme-real',
          isDemo: 0,
          currency: 'USD',
          timezone: 'UTC',
        })
        .run();
    }
  });
});
