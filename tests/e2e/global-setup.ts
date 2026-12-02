/**
 * Global setup (P8): start every E2E run from an empty scratch
 * database so the first spec sees the "No workspace yet" empty state.
 * Only files under tests/e2e/.scratch/ are removed — never the real
 * dashboard database.
 *
 * A `next dev` server orphaned by an earlier run keeps port 3000 and
 * its database file open, so a new run's server cannot bind and the
 * tests silently hit the stale server with old workspaces (seen
 * 2026-12-02: the empty-database spec failed three runs in a row
 * although the app was correct). Deleting the scratch files here is
 * not enough on its own when an orphan holds the old file open — if
 * the empty-database spec ever fails again, check for a stale dev
 * server on port 3000 first (`ss -ltnp | grep 3000`) and stop it
 * before re-running.
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default function globalSetup(): void {
  const scratchDir = join(__dirname, '.scratch');
  mkdirSync(scratchDir, { recursive: true });
  for (const name of readdirSync(scratchDir)) {
    if (name.startsWith('e2e-') || name.startsWith('e2e.')) {
      rmSync(join(scratchDir, name), { force: true });
    }
  }
}
