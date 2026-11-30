/**
 * Isolated test databases. Every test gets its own temp-file SQLite
 * database with migrations + isolation triggers applied, so tests never
 * share state and WAL behaviour matches production.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeDatabase,
  createDatabase,
  runMigrations,
  type AppDatabase,
} from '@dmad/core';

export interface TestDb {
  db: AppDatabase;
  /** Absolute path of the temp database file. */
  path: string;
  /** Temp directory holding the database file (removed by cleanup). */
  dir: string;
  /** Close the connection and delete the temp directory. */
  cleanup: () => void;
}

/** Create a fresh, migrated, isolated test database. */
export function createTestDb(): TestDb {
  const dir = mkdtempSync(join(tmpdir(), 'dmad-test-'));
  const path = join(dir, 'test.db');
  const db = createDatabase(path);
  runMigrations(db);
  let cleaned = false;
  return {
    db,
    path,
    dir,
    cleanup: () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      closeDatabase(db);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
