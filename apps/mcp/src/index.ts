#!/usr/bin/env node
/**
 * MCP server CLI entry (P10).
 *
 * Usage:
 *   pnpm --filter @dmad/mcp start -- --stdio            # default: stdio
 *   pnpm --filter @dmad/mcp start -- --http [--port 3001] [--host 127.0.0.1]
 *
 * Database path: --db-path <path> or the DMAD_DATABASE_PATH environment
 * variable, else the default data/dashboard.db (see core db/client.ts).
 * HTTP mode requires a Bearer API key per request (verified against the
 * api_keys table); stdio mode is local trust. The MCP SDK must be
 * installed (REQUIRED-DEPS in the P10 notes) — without it, startup fails
 * with a clear McpSdkNotInstalledError instead of a cryptic import error.
 */
import { closeDb, getDb, getDefaultDatabasePath } from '@dmad/core';
import { serveHttp, serveStdio } from './sdk-adapter';
import type { McpContext } from './tools/types';

interface CliOptions {
  mode: 'stdio' | 'http';
  port: number;
  host: string;
  dbPath: string | undefined;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    mode: 'stdio',
    port: Number(process.env.MCP_PORT ?? 3001),
    host: process.env.MCP_HOST ?? '127.0.0.1',
    dbPath: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      // End-of-options separator (pnpm passes it through): ignore it
      // so `pnpm --filter @dmad/mcp start -- --stdio` works.
      continue;
    }
    if (arg === '--http') {
      options.mode = 'http';
    } else if (arg === '--stdio') {
      options.mode = 'stdio';
    } else if (arg === '--port') {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error('--port must be an integer between 1 and 65535');
      }
      options.port = value;
      i += 1;
    } else if (arg === '--host') {
      const value = argv[i + 1];
      if (value === undefined || value === '') {
        throw new Error('--host needs a value');
      }
      options.host = value;
      i += 1;
    } else if (arg === '--db-path') {
      const value = argv[i + 1];
      if (value === undefined || value === '') {
        throw new Error('--db-path needs a value');
      }
      options.dbPath = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const db = getDb(options.dbPath ?? getDefaultDatabasePath());
  const ctx: McpContext = { db, actorId: 'mcp-agent' };
  const shutdown = (): void => {
    closeDb();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (options.mode === 'http') {
    await serveHttp(ctx, { port: options.port, host: options.host });
    console.error(
      `dmad-mcp: Streamable HTTP listening on http://${options.host}:${options.port}/mcp`,
    );
  } else {
    await serveStdio(ctx);
  }
}

main().catch((error: unknown) => {
  console.error(
    `dmad-mcp: failed to start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
