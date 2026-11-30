/**
 * SQLite connection management.
 *
 * Single-file database, WAL mode, with the pragmas the plan requires:
 * - journal_mode = WAL (concurrent readers + one writer across web, worker,
 *   and MCP processes)
 * - busy_timeout = 5000 (plan section 9 SQLITE_BUSY mitigation)
 * - foreign_keys = ON (referential integrity for the import chain
 *   workspace -> source -> batch -> metric)
 * - synchronous = NORMAL (safe with WAL)
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database, {
  type Database as BetterSqlite3Database,
} from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

/**
 * The Drizzle handle for the whole app. drizzle-orm 0.45 types the raw
 * better-sqlite3 client only on the `drizzle()` return intersection, so
 * the alias repeats it here: every caller (migrations, tests, engines)
 * reaches raw SQL through `db.$client`.
 */
export type AppDatabase = BetterSQLite3Database<typeof schema> & {
  $client: BetterSqlite3Database;
};

export const DEFAULT_DATABASE_PATH = 'data/dashboard.db';

/** Resolve the database path: DMAD_DATABASE_PATH env var, or the default. */
export function getDefaultDatabasePath(): string {
  const fromEnv = process.env.DMAD_DATABASE_PATH;
  if (fromEnv !== undefined && fromEnv !== '') {
    return resolve(fromEnv);
  }
  return resolve(DEFAULT_DATABASE_PATH);
}

/**
 * Create a new database connection at `path` with the required pragmas.
 * The caller owns the connection and must close it (see closeDatabase).
 * Use `:memory:` for throwaway connections (tests use temp files instead,
 * so WAL behaviour matches production).
 */
export function createDatabase(path: string): AppDatabase {
  if (path !== ':memory:') {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const client = new Database(path);
  client.pragma('journal_mode = WAL');
  client.pragma('busy_timeout = 5000');
  client.pragma('foreign_keys = ON');
  client.pragma('synchronous = NORMAL');
  return drizzle(client, { schema });
}

/** Close a database created by createDatabase. Safe to call twice. */
export function closeDatabase(db: AppDatabase): void {
  const client = db.$client;
  if (client.open) {
    client.close();
  }
}

interface SingletonEntry {
  path: string;
  db: AppDatabase;
}

let singleton: SingletonEntry | null = null;

/**
 * Process-wide singleton for the default database (web/worker/MCP share one
 * connection per process). A different explicit path gets its own entry and
 * replaces the cached one after closing the previous connection.
 */
export function getDb(path?: string): AppDatabase {
  const resolved = path === undefined ? getDefaultDatabasePath() : resolve(path);
  if (singleton !== null && singleton.path === resolved && singleton.db.$client.open) {
    return singleton.db;
  }
  if (singleton !== null) {
    closeDatabase(singleton.db);
  }
  const db = createDatabase(resolved);
  singleton = { path: resolved, db };
  return db;
}

/** Close the singleton connection, if one exists. */
export function closeDb(): void {
  if (singleton !== null) {
    closeDatabase(singleton.db);
    singleton = null;
  }
}
