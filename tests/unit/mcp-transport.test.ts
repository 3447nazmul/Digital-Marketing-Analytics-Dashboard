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
import { loadMcpSdk, McpSdkNotInstalledError } from '../../apps/mcp/src/sdk-adapter';
import {
  createDefaultApiKeyVerifier,
  createMcpRegistry,
  handleJsonRpcMessage,
  LocalJsonRpcTransport,
  TOOL_DEFINITIONS,
} from '../../apps/mcp/src/server';
import type { McpContext } from '../../apps/mcp/src/tools/types';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };

describe('MCP tools/list — advertised schemas match the parsers', () => {
  it('lists all 8 tools exactly once', () => {
    const names = TOOL_DEFINITIONS.map((def) => def.name);
    expect(names).toHaveLength(8);
    expect(new Set(names).size).toBe(8);
    expect(names).toEqual(
      expect.arrayContaining([
        'get_kpis',
        'list_campaigns',
        'anomaly_report',
        'generate_report',
        'ask_analytics',
        'list_alerts',
        'get_recommendations',
        'get_activity_log',
      ]),
    );
  });

  it('inputSchema required keys match the parser’s required keys', () => {
    for (const def of TOOL_DEFINITIONS) {
      const schema = def.inputJsonSchema as {
        type?: string;
        properties?: Record<string, unknown>;
        required?: string[];
      };
      expect(schema.type).toBe('object');
      const parser = def.parser as unknown as {
        safeParse?: (input: unknown) => {
          success: boolean;
          error?: { issues: { code: string; path: (string | number)[] }[] };
        };
        shape?: Record<string, unknown>;
      };
      if (typeof parser.safeParse === 'function') {
        // Behavioural probe: parsing {} reports every missing required key.
        // Any issue whose path names exactly one key comes from that key
        // being absent (zod v4 reports a missing enum field as
        // 'invalid_value', a missing string/number as 'invalid_type').
        const probed = parser.safeParse({});
        expect(probed.success).toBe(false);
        const missing = new Set(
          (probed.error?.issues ?? [])
            .filter((issue) => issue.path.length === 1)
            .map((issue) => String(issue.path[0])),
        );
        expect(new Set(schema.required ?? [])).toEqual(missing);
        // Property keys match the frozen shape keys exactly.
        expect(new Set(Object.keys(schema.properties ?? {}))).toEqual(
          new Set(Object.keys(parser.shape ?? {})),
        );
      } else {
        // Hand-written parsers: only workspace_id is required.
        expect(schema.required).toEqual(['workspace_id']);
      }
    }
  });
});

describe('MCP JSON-RPC dispatch', () => {
  let tdb: TestDb;
  let transport: LocalJsonRpcTransport;

  beforeEach(() => {
    tdb = createTestDb();
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    seedKpiFixture(tdb.db, ws.id, 0);
    transport = new LocalJsonRpcTransport({
      db: tdb.db,
      actorId: 'mcp-test',
    });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  it('answers initialize with the protocol version and server info', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'dmad-mcp', version: '0.1.0' },
      },
    });
  });

  it('returns null for notifications', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(response).toBeNull();
    const notified = await transport.notify({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: {},
    });
    expect(notified).toBeNull();
  });

  it('answers ping with an empty result', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    });
    expect(response).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('lists tools with JSON Schemas over tools/list', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    });
    expect(response?.jsonrpc).toBe('2.0');
    const result = (
      response as { result: { tools: { name: string; inputSchema: unknown }[] } }
    ).result;
    expect(result.tools).toHaveLength(8);
    for (const tool of result.tools) {
      expect(typeof tool.name).toBe('string');
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
    }
  });

  it('routes tools/call to the registry and returns structured content', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'get_kpis',
        arguments: { workspace_id: 'ws_real', ...RANGE },
      },
    });
    const result = (
      response as {
        result: {
          content: { text: string }[];
          structuredContent: { kpis: unknown[] };
          isError?: boolean;
        };
      }
    ).result;
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.kpis).toHaveLength(8);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toEqual(
      result.structuredContent,
    );
  });

  it('returns a tool error (not a protocol error) for a failing call', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'get_kpis',
        arguments: { workspace_id: 'ws_missing', ...RANGE },
      },
    });
    const result = (
      response as { result: { isError: boolean; content: { text: string }[] } }
    ).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('workspace not found');
  });

  it('returns -32602 for tools/call without a tool name', async () => {
    const response = await transport.request({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {},
    });
    expect(response).toEqual({
      jsonrpc: '2.0',
      id: 6,
      error: { code: -32602, message: expect.stringContaining('tool name') },
    });
  });

  it('returns -32601 for unknown methods and -32600 for invalid requests', async () => {
    const unknown = await transport.request({
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/list',
    });
    expect(unknown).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32601, message: expect.stringContaining('resources/list') },
    });
    const invalid = await handleJsonRpcMessage(
      { db: tdb.db, actorId: 'mcp-test' },
      { jsonrpc: '2.0', id: 8 },
    );
    expect(invalid).toEqual({
      jsonrpc: '2.0',
      id: 8,
      error: { code: -32600, message: expect.any(String) },
    });
    expect(await transport.request('not-an-object')).toBeNull();
  });
});

describe('MCP HTTP key scoping', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function insertApiKey(db: AppDatabase, workspaceId: string, token: string) {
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
        JSON.stringify(['mcp:read']),
        new Date().toISOString(),
      );
  }

  it('verifies a stored key hash and rejects unknown tokens', () => {
    const ws = seedWorkspace(tdb.db, { id: 'ws_real', isDemo: 0 });
    insertApiKey(tdb.db, ws.id, 'secret-token-123');
    const verifier = createDefaultApiKeyVerifier();
    const verified = verifier(tdb.db, 'secret-token-123');
    expect(verified?.workspaceId).toBe(ws.id);
    expect(verified?.keyId).toBeDefined();
    expect(verifier(tdb.db, 'wrong-token')).toBeNull();
    expect(verifier(tdb.db, '')).toBeNull();
  });

  it('rejects cross-workspace calls when the context is key-scoped', async () => {
    const a = seedWorkspace(tdb.db, { id: 'ws_a', isDemo: 0 });
    seedWorkspace(tdb.db, { id: 'ws_b', isDemo: 0 });
    seedKpiFixture(tdb.db, a.id, 0);
    const ctx: McpContext = {
      db: tdb.db,
      actorId: 'mcp-test',
      authorizedWorkspaceId: 'ws_a',
    };
    const reg = createMcpRegistry(ctx);
    const rejected = await reg.callTool('get_kpis', {
      workspace_id: 'ws_b',
      ...RANGE,
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0]?.text).toContain('not authorized');
    const allowed = await reg.callTool('get_kpis', {
      workspace_id: 'ws_a',
      ...RANGE,
    });
    expect(allowed.isError).toBeUndefined();
    // The rejected attempt is still audit-logged against the requested workspace.
    const entries = getActivityLog(tdb.db, { workspaceId: 'ws_b' });
    expect(
      entries.some(
        (entry) =>
          entry.action === 'mcp.get_kpis' && entry.status === 'failed',
      ),
    ).toBe(true);
  });
});

describe('MCP SDK loader', () => {
  it('throws McpSdkNotInstalledError when the SDK import fails', async () => {
    await expect(
      loadMcpSdk(async () => {
        throw new Error('module not found');
      }),
    ).rejects.toBeInstanceOf(McpSdkNotInstalledError);
  });

  it('throws McpSdkNotInstalledError when the exports are absent', async () => {
    await expect(loadMcpSdk(async () => ({}))).rejects.toBeInstanceOf(
      McpSdkNotInstalledError,
    );
  });

  it('loads through an importer returning the expected exports', async () => {
    class FakeServer {}
    class FakeStdio {}
    class FakeHttp {}
    const loaded = await loadMcpSdk(async (specifier: string) => {
      if (specifier.endsWith('mcp.js')) {
        return { McpServer: FakeServer };
      }
      if (specifier.endsWith('stdio.js')) {
        return { StdioServerTransport: FakeStdio };
      }
      if (specifier.endsWith('streamableHttp.js')) {
        return { StreamableHTTPServerTransport: FakeHttp };
      }
      return { z: { object: () => ({}) } };
    });
    expect(loaded.sdk.McpServer).toBe(FakeServer);
    expect(loaded.sdk.StdioServerTransport).toBe(FakeStdio);
    expect(loaded.sdk.StreamableHTTPServerTransport).toBe(FakeHttp);
  });
});
