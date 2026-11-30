/**
 * Global setup (P8): start every E2E run from an empty scratch
 * database so the first spec sees the "No workspace yet" empty state.
 * Only files under tests/e2e/.scratch/ are removed — never the real
 * dashboard database.
 */
import { rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default function globalSetup(): void {
  const scratchDir = join(__dirname, '.scratch');
  mkdirSync(scratchDir, { recursive: true });
  for (const suffix of ['e2e.db', 'e2e.db-wal', 'e2e.db-shm']) {
    rmSync(join(scratchDir, suffix), { force: true });
  }
}
