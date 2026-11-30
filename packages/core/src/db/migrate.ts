/**
 * Migrations + demo/real isolation triggers.
 *
 * Tables come from drizzle-kit migrations in packages/core/drizzle/.
 * The isolation triggers (plan section 3, rule R6) are applied here with
 * CREATE TRIGGER IF NOT EXISTS so they exist no matter which path created
 * the database, and so re-running migrations is always safe.
 *
 * Triggers reject any daily_metrics or campaigns row whose is_demo flag
 * does not match its workspace's is_demo flag. A missing workspace row
 * leaves the WHEN clause NULL (no fire); the foreign-key constraint then
 * rejects the row, because foreign_keys is ON (see client.ts).
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  closeDatabase,
  createDatabase,
  getDefaultDatabasePath,
  type AppDatabase,
} from './client';

export const MIGRATIONS_FOLDER = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'drizzle',
);

const ISOLATION_ERROR =
  'demo/real isolation violation: row is_demo does not match workspace is_demo';

export const TRIGGER_STATEMENTS: readonly string[] = [
  `CREATE TRIGGER IF NOT EXISTS trg_daily_metrics_demo_isolation
BEFORE INSERT ON daily_metrics
FOR EACH ROW
WHEN NEW.is_demo <> (SELECT is_demo FROM workspaces WHERE id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, '${ISOLATION_ERROR}');
END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_daily_metrics_demo_isolation_update
BEFORE UPDATE OF is_demo ON daily_metrics
FOR EACH ROW
WHEN NEW.is_demo <> (SELECT is_demo FROM workspaces WHERE id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, '${ISOLATION_ERROR}');
END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_campaigns_demo_isolation
BEFORE INSERT ON campaigns
FOR EACH ROW
WHEN NEW.is_demo <> (SELECT is_demo FROM workspaces WHERE id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, '${ISOLATION_ERROR}');
END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_campaigns_demo_isolation_update
BEFORE UPDATE OF is_demo ON campaigns
FOR EACH ROW
WHEN NEW.is_demo <> (SELECT is_demo FROM workspaces WHERE id = NEW.workspace_id)
BEGIN
  SELECT RAISE(ABORT, '${ISOLATION_ERROR}');
END;`,
];

/** Create the isolation triggers if they do not exist yet (idempotent). */
export function ensureIsolationTriggers(db: AppDatabase): void {
  for (const statement of TRIGGER_STATEMENTS) {
    db.$client.exec(statement);
  }
}

/**
 * Apply pending drizzle migrations, then ensure the isolation triggers.
 * Safe to run repeatedly: drizzle tracks applied migrations in its journal
 * table, and trigger creation is IF NOT EXISTS.
 */
export function runMigrations(
  db: AppDatabase,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): void {
  migrate(db, { migrationsFolder });
  ensureIsolationTriggers(db);
}

function isMainModule(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) {
    return false;
  }
  return fileURLToPath(import.meta.url) === invoked;
}

/** CLI: `pnpm db:migrate` — create/upgrade the default database. */
if (isMainModule()) {
  const path = getDefaultDatabasePath();
  const startedAt = Date.now();
  const db = createDatabase(path);
  try {
    runMigrations(db);
    const tables = db.$client
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'",
      )
      .get() as { n: number };
    const triggers = db.$client
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_%'",
      )
      .get() as { n: number };
    console.log(
      `migrations applied: ${path} (${tables.n} tables, ${triggers.n} isolation triggers, ${Date.now() - startedAt} ms)`,
    );
  } finally {
    closeDatabase(db);
  }
}
