/**
 * Live Streamable HTTP round-trip test (integration item C): the real
 * serveHttp server on a loopback port, driven with raw JSON-RPC over
 * fetch (the SDK client is only a convenience wrapper; the server
 * side — verifier, session binding, registry dispatch — is what is
 * under test here, and the SDK registration path was already proven
 * by the 2026-11-29 smoke run). Covers the initialize handshake,
 * tools/list, a real tools/call, scope denial over HTTP, the 401
 * paths, and session scope binding.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex, type AppDatabase } from '@dmad/core';
import {
  createTestDb,
  seedKpiFixture,
  seedWorkspace,
  type TestDb,
} from '@dmad/test-utils';
import {
  serveHttp,
  type HttpServerHandle,
} from '../../apps/mcp/src/sdk-adapter';

const RANGE = { start_date: '2026-10-01', end_date: '2026-10-10' };
const PROTOCOL_VERSION = '2024-11-05';

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

function parseResponseBody(text: string): JsonRpcMessage[] {
  const trimmed = text.trim();
  if (trimmed === '') {
    return [];
  }
  if (!trimmed.includes('data:')) {
    return [JSON.parse(trimmed) as JsonRpcMessage];
  }
  const messages: JsonRpcMessage[] = [];
  for (const line of trimmed.split('\n')) {
    const data = line.startsWith('data:') ? line.slice('data:'.length).trim() : '';
    if (data !== '' && data !== '[DONE]') {
      messages.push(JSON.parse(data) as JsonRpcMessage);
    }
  }
  return messages;
}

describe('MCP serveHttp live round-trip', () => {
  let tdb: TestDb;
  let handle: HttpServerHandle;
  let baseUrl: string;
  let sessionId: string | undefined;

  function insertApiKey(
    db: AppDatabase,
    workspaceId: string,
    token: string,
    scopesJson: string,
  ): void {
    db.$client
      .prepare(
        'INSERT INTO api_keys (id, workspace_id, name, key_prefix, key_hash, scopes_json, last_used_at, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
      )
      .run(
        randomUUID(),
        workspaceId,
        'http live key',
        'dmad_test',
        sha256Hex(token),
        scopesJson,
        new Date().toISOString(),
      );
  }

  async function post(
    body: unknown,
    options: { token?: string; session?: string } = {},
  ): Promise<{ status: number; messages: JsonRpcMessage[]; headers: Headers }> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
    };
    if (options.token !== undefined) {
      headers.authorization = `Bearer ${options.token}`;
    }
    if (options.session !== undefined) {
      headers['mcp-session-id'] = options.session;
    }
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, messages: parseResponseBody(text), headers: res.headers };
  }

  beforeAll(async () => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: 'ws_a', isDemo: 0 });
    seedKpiFixture(tdb.db, 'ws_a', 0);
    insertApiKey(tdb.db, 'ws_a', 'http-live-token', JSON.stringify(['kpis:read']));
    insertApiKey(tdb.db, 'ws_a', 'http-wide-token', JSON.stringify(['*']));

    handle = await serveHttp(
      { db: tdb.db, actorId: 'mcp-http-test' },
      { port: 0, host: '127.0.0.1' },
    );
    baseUrl = `http://127.0.0.1:${handle.port}`;
  });

  afterAll(async () => {
    await handle.close();
    tdb.cleanup();
  });

  it('rejects requests without a valid bearer token', async () => {
    const noAuth = await post({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(noAuth.status).toBe(401);
    const wrong = await post(
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { token: 'wrong-token' },
    );
    expect(wrong.status).toBe(401);
  });

  it('completes the initialize handshake and opens a session', async () => {
    const init = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'dmad-http-test', version: '0.0.0' },
        },
      },
      { token: 'http-live-token' },
    );
    expect(init.status).toBe(200);
    sessionId = init.headers.get('mcp-session-id') ?? undefined;
    expect(sessionId).toBeDefined();
    const result = init.messages[0]?.result;
    expect(result?.protocolVersion).toBe(PROTOCOL_VERSION);
    const serverInfo = result?.serverInfo as { name?: string } | undefined;
    expect(serverInfo?.name).toBe('dmad-mcp');

    const notified = await post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { token: 'http-live-token', session: sessionId },
    );
    expect([200, 202]).toContain(notified.status);
  });

  it('lists all 8 tools over HTTP', async () => {
    const listed = await post(
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { token: 'http-live-token', session: sessionId },
    );
    expect(listed.status).toBe(200);
    const tools = listed.messages[0]?.result?.tools as
      | Array<{ name: string; inputSchema: unknown }>
      | undefined;
    expect(tools).toHaveLength(8);
    expect(tools?.map((t) => t.name)).toEqual(
      expect.arrayContaining(['get_kpis', 'generate_report']),
    );
  });

  it('runs a real get_kpis call over HTTP', async () => {
    const called = await post(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_kpis',
          arguments: { workspace_id: 'ws_a', ...RANGE },
        },
      },
      { token: 'http-live-token', session: sessionId },
    );
    expect(called.status).toBe(200);
    const result = called.messages[0]?.result as
      | { content?: Array<{ text?: string }>; isError?: boolean }
      | undefined;
    expect(result?.isError).toBeUndefined();
    const payload = JSON.parse(
      result?.content?.[0]?.text ?? '{}',
    ) as { kpis?: unknown[]; workspace_id?: string };
    expect(payload.workspace_id).toBe('ws_a');
    expect(payload.kpis).toHaveLength(8);
  });

  it('denies an out-of-scope tool call over HTTP', async () => {
    const denied = await post(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'list_alerts',
          arguments: { workspace_id: 'ws_a' },
        },
      },
      { token: 'http-live-token', session: sessionId },
    );
    expect(denied.status).toBe(200);
    const result = denied.messages[0]?.result as
      | { content?: Array<{ text?: string }>; isError?: boolean }
      | undefined;
    expect(result?.isError).toBe(true);
    expect(result?.content?.[0]?.text).toContain('lacks required scope');
    expect(result?.content?.[0]?.text).toContain('alerts:read');
  });

  it('rejects session reuse by a differently scoped key', async () => {
    const reused = await post(
      { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} },
      { token: 'http-wide-token', session: sessionId },
    );
    expect(reused.status).toBe(401);
  });
});
