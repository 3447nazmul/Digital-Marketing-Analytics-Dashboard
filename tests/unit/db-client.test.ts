import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeDb, createDatabase, closeDatabase, getDb } from '@dmad/core';

describe('database client pragmas', () => {
  it('enables WAL mode, foreign keys, and the busy timeout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dmad-pragmas-'));
    const db = createDatabase(join(dir, 'pragmas.db'));
    try {
      const journalMode = db.$client
        .pragma('journal_mode') as { journal_mode: string }[];
      expect(journalMode[0]?.journal_mode).toBe('wal');
      const foreignKeys = db.$client.pragma('foreign_keys') as {
        foreign_keys: number;
      }[];
      expect(foreignKeys[0]?.foreign_keys).toBe(1);
      const busyTimeout = db.$client.pragma('busy_timeout') as {
        timeout: number;
      }[];
      expect(busyTimeout[0]?.timeout).toBe(5000);
    } finally {
      closeDatabase(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('getDb returns the same instance for the same path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dmad-singleton-'));
    const path = join(dir, 'singleton.db');
    try {
      const first = getDb(path);
      const second = getDb(path);
      expect(second).toBe(first);
      expect(first.$client.open).toBe(true);
    } finally {
      closeDb();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closeDatabase is safe to call twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dmad-close-'));
    const db = createDatabase(join(dir, 'close.db'));
    closeDatabase(db);
    expect(() => closeDatabase(db)).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });
});
