import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DemoRealMismatchError,
  WorkspaceNotFoundError,
  assertWorkspaceMode,
  getWorkspaceMode,
  requireWorkspaceScope,
} from '@dmad/core';
import { createTestDb, seedWorkspace, type TestDb } from '@dmad/test-utils';

describe('demo-guard', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedWorkspace(tdb.db, { id: 'ws_demo', isDemo: 1 });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('reads the workspace mode from the database', () => {
    expect(getWorkspaceMode(tdb.db, 'ws_real')).toBe('real');
    expect(getWorkspaceMode(tdb.db, 'ws_demo')).toBe('demo');
  });

  it('throws WorkspaceNotFoundError for an unknown workspace', () => {
    expect(() => getWorkspaceMode(tdb.db, 'ws_nope')).toThrowError(
      WorkspaceNotFoundError,
    );
    try {
      getWorkspaceMode(tdb.db, 'ws_nope');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceNotFoundError);
      expect((error as WorkspaceNotFoundError).workspaceId).toBe('ws_nope');
    }
  });

  it('assertWorkspaceMode returns the mode on match', () => {
    expect(assertWorkspaceMode(tdb.db, 'ws_real', 'real')).toBe('real');
    expect(assertWorkspaceMode(tdb.db, 'ws_demo', 'demo')).toBe('demo');
  });

  it('assertWorkspaceMode throws DemoRealMismatchError on mismatch', () => {
    expect(() =>
      assertWorkspaceMode(tdb.db, 'ws_real', 'demo'),
    ).toThrowError(DemoRealMismatchError);
    try {
      assertWorkspaceMode(tdb.db, 'ws_demo', 'real');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DemoRealMismatchError);
      const mismatch = error as DemoRealMismatchError;
      expect(mismatch.workspaceId).toBe('ws_demo');
      expect(mismatch.expected).toBe('real');
      expect(mismatch.actual).toBe('demo');
    }
  });

  it('requireWorkspaceScope returns the exact WHERE-clause values', () => {
    expect(requireWorkspaceScope(tdb.db, 'ws_real')).toEqual({
      workspaceId: 'ws_real',
      isDemo: 0,
      dataMode: 'real',
    });
    expect(requireWorkspaceScope(tdb.db, 'ws_demo')).toEqual({
      workspaceId: 'ws_demo',
      isDemo: 1,
      dataMode: 'demo',
    });
  });
});
