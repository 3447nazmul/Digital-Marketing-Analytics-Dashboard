/**
 * Database access for web route handlers.
 *
 * The process-wide singleton from @dmad/core is shared with the worker
 * and MCP processes' own singletons (one connection per process).
 * Migrations run lazily, exactly once per database path, so a fresh
 * checkout serves its first request against a migrated database
 * without a separate setup step. Migrations are idempotent (drizzle
 * journal + idempotent trigger assertions), so the lazy run is safe
 * under concurrency within one process; the SQLite busy_timeout
 * (5000 ms, set by the core client) covers cross-process contention.
 */
import {
  getDb,
  getDefaultDatabasePath,
  runMigrations,
  type AppDatabase,
} from '@dmad/core';

const migratedPaths = new Set<string>();

/** Get the request database, applying migrations once per path. */
export function getRequestDb(path?: string): AppDatabase {
  const db = getDb(path);
  const key = path === undefined ? getDefaultDatabasePath() : path;
  if (!migratedPaths.has(key)) {
    runMigrations(db);
    migratedPaths.add(key);
  }
  return db;
}
