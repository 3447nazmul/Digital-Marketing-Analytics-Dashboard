/**
 * MCP scope enforcement tests (integration item B): the registry
 * rejects out-of-scope tool calls before the handler runs, under the
 * shared P7 scope vocabulary; the HTTP verifier returns the key's
 * stored scopes; stdio (no key) stays unrestricted.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getActivityLog,
  sha256Hex,
  type AppDatabase,
} from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import {
  createDefaultApiKeyVerifier,
  createMcpRegistry,
  TOOL_DEFINITIONS,
} from '../../apps/mcp/src/server';
import type { McpContext } from '../../apps/mcp/src/tools/types';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

const EXPECTED_SCOPES: Record<string, string> = {
  get_kpis: 'kpis:read',
  list_campaigns: 'campaigns:read',
  anomaly_report: 'anomalies:read',
  generate_report: 'reports:write',
  ask_analytics: 'ai:read',
  list_alerts: 'alerts:read',
  get_recommendations: 'recommendations:read',
  get_activity_log: 'activity:read',
};

describe('MCP tool required scopes', () => {
  it('declares exactly the scope the REST equivalent requires', () => {
    expect(TOOL_DEFINITIONS).toHaveLength(8);
    for (const def of TOOL_DEFINITIONS) {
      expect(def.requiredScope).toBe(EXPECTED_SCOPES[def.name]);
    }
  });
});

describe('MCP registry scope enforcement', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_a', isDemo: 0 });
    seedKpiFixture(tdb.db, 'ws_a', 0);
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function registryWithScopes(scopes: string[] | undefined): ReturnType<
    typeof createMcpRegistry
  > {
    const ctx: McpContext = {
      db: tdb.db,
      actorId: 'mcp-test',
      authorizedWorkspaceId: 'ws_a',
      ...(scopes === undefined ? {} : { authorizedScopes: scopes }),
    };
    return createMcpRegistry(ctx);
  }

  it('rejects a call whose scope the key does not hold, before the handler runs', async () => {
    const reg = registryWithScopes(['campaigns:read']);
    const rejected = await reg.callTool('get_kpis', {
      workspace_id: 'ws_a',
      ...RANGE,
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]?.text).toContain('lacks required scope');
    expect(rejected.content[0]?.text).toContain('kpis:read');
    // No successful handler run was audit-logged.
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_a' });
    expect(
      entries.some(
        (entry) => entry.action === 'mcp.get_kpis' && entry.status === 'success',
      ),
    ).toBe(false);
  });

  it('treats read as insufficient for a write-scoped tool', async () => {
    const reg = registryWithScopes(['reports:read']);
    const rejected = await reg.callTool('generate_report', {
      workspace_id: 'ws_a',
      period_start: RANGE.start_date,
      period_end: RANGE.end_date,
      format: 'json',
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]?.text).toContain('reports:write');
  });

  it('allows the call when the key holds the required scope', async () => {
    const reg = registryWithScopes(['kpis:read']);
    const allowed = await reg.callTool('get_kpis', {
      workspace_id: 'ws_a',
      ...RANGE,
    });
    expect(allowed.isError).toBeUndefined();
  });

  it('treats an empty scope list and "*" as unrestricted', async () => {
    for (const scopes of [[], ['*']] as string[][]) {
      const reg = registryWithScopes(scopes);
      const allowed = await reg.callTool('get_kpis', {
        workspace_id: 'ws_a',
        ...RANGE,
      });
      expect(allowed.isError).toBeUndefined();
    }
  });

  it('applies no scope check in stdio local-trust mode', async () => {
    const reg = registryWithScopes(undefined);
    const allowed = await reg.callTool('get_kpis', {
      workspace_id: 'ws_a',
      ...RANGE,
    });
    expect(allowed.isError).toBeUndefined();
  });
});

describe('MCP API key verifier scopes', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function insertApiKey(
    db: AppDatabase,
    workspaceId: string,
    token: string,
    scopesJson: string | null,
  ): void {
    db.$client
      .prepare(
        'INSERT INTO api_keys (id, workspace_id, name, key_prefix, key_hash, scopes_json, last_used_at, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
      )
      .run(
        randomUUID(),
        workspaceId,
        'test key',
        'dmad_test',
        sha256Hex(token),
        scopesJson,
        new Date().toISOString(),
      );
  }

  it('returns the key’s stored scopes', () => {
    insertApiKey(
      tdb.db,
      'ws_real',
      'scoped-token',
      JSON.stringify(['kpis:read', 'alerts:read']),
    );
    const verified = createDefaultApiKeyVerifier()(tdb.db, 'scoped-token');
    expect(verified?.workspaceId).toBe('ws_real');
    expect(verified?.scopes).toEqual(['kpis:read', 'alerts:read']);
  });

  it('resolves malformed or null scopes_json to the unrestricted empty list', () => {
    insertApiKey(tdb.db, 'ws_real', 'bad-json-token', 'not json');
    insertApiKey(tdb.db, 'ws_real', 'null-scopes-token', null);
    const verifier = createDefaultApiKeyVerifier();
    expect(verifier(tdb.db, 'bad-json-token')?.scopes).toEqual([]);
    expect(verifier(tdb.db, 'null-scopes-token')?.scopes).toEqual([]);
  });
});
