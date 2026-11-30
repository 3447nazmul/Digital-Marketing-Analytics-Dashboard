/**
 * Playwright configuration (P8).
 *
 * Prerequisites (both met 2026-11-30): the Chromium browser download
 * was owner-approved, and the TypeScript 7 / Next.js 15.5 config-load
 * failure is fixed (repo pins typescript ^5.9.0). NOTE: the Playwright
 * downloader fails in this sandbox (CDN + mirror, 3 attempts
 * 2026-11-30) — if the browser binaries are missing, place
 * Chrome-for-Testing zips manually in the Playwright cache layout;
 * see the project notes.
 *
 * One worker only: SQLite has a single writer, and the specs share
 * one scratch database so the earliest-workspace fallback never
 * surprises a spec that always passes ?workspace= explicitly.
 */
import { defineConfig, devices } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scratchDir = join(__dirname, '.scratch');

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 720 },
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm --filter @dmad/web dev --port 3000',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DMAD_DATABASE_PATH: join(scratchDir, 'e2e.db'),
      PORT: '3000',
    },
  },
});
