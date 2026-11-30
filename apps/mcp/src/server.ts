/**
 * MCP registry + JSON-RPC dispatch (P10).
 *
 * This module is deliberately free of the MCP SDK: it implements the
 * tool registry, the `tools/list` / `tools/call` handling, and a minimal
 * JSON-RPC 2.0 dispatcher over plain objects, so every behaviour here is
 * unit-testable without @modelcontextprotocol/sdk installed. The thin
 * SDK adapter (sdk-adapter.ts) binds this registry to the real stdio and
 * Streamable HTTP transports; it is unverified until the central install
 * lands and the Chief checks it against the installed SDK.
 *
 * Rules enforced here, for every tool uniformly (R6, R17, R18):
 * - Input is validated by the tool's parser before its handler runs;
 *   invalid input is a tool error (isError), never a crash.
 * - When the context carries `authorizedWorkspaceId` (HTTP Bearer key
 *   scope), a call for any other workspace is rejected before its
 *   handler runs (cross-workspace rejection).
 * - When the context carries `authorizedScopes`, a call whose tool
 *   requires a scope the key does not hold is rejected before its
 *   handler runs, under P7's shared `<resource>:read|write`
 *   vocabulary (empty scope list or `*` means unrestricted).
 * - Every call is recorded in the append-only activity_log AFTER the
 *   handler returns, with actorType `mcp_agent` — so a call to
 *   get_activity_log never lists its own entry. Logging failures are
 *   swallowed (a foreign-key failure for an unknown workspace must
 *   never mask the tool's own result); the tool result is authoritative.
 * - Handlers are read-only or draft/report-only. Nothing here can spend
 *   money, edit campaigns, or message clients (R14–R16, R18).
 */
import {
  hasScope,
  logActivity,
  parseScopesJson,
  sha256Hex,
  type AppDatabase,
} from '@dmad/core';
import { anomalyReportTool } from './tools/anomaly-report';
import { askAnalyticsTool } from './tools/ask-analytics';
import { generateReportTool } from './tools/generate-report';
import { getActivityLogTool } from './tools/get-activity-log';
import { getKpisTool } from './tools/get-kpis';
import { getRecommendationsTool } from './tools/get-recommendations';
import { listAlertsTool } from './tools/list-alerts';
import { listCampaignsTool } from './tools/list-campaigns';
import {
  McpAuthorizationError,
  McpScopeError,
  type McpCallResult,
  type McpContext,
  type ToolDefinition,
} from './tools/types';

export type AnyToolDefinition = ToolDefinition<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any
>;

export const TOOL_DEFINITIONS: AnyToolDefinition[] = [
  getKpisTool as AnyToolDefinition,
  listCampaignsTool as AnyToolDefinition,
  anomalyReportTool as AnyToolDefinition,
  generateReportTool as AnyToolDefinition,
  askAnalyticsTool as AnyToolDefinition,
  listAlertsTool as AnyToolDefinition,
  getRecommendationsTool as AnyToolDefinition,
  getActivityLogTool as AnyToolDefinition,
];

export const MCP_SERVER_NAME = 'dmad-mcp';
export const MCP_SERVER_VERSION = '0.1.0';
/** Protocol version answered by the `initialize` handshake. */
export const MCP_PROTOCOL_VERSION = '2024-11-05';

export interface McpRegistry {
  readonly definitions: readonly AnyToolDefinition[];
  listTools(): {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }[];
  callTool(name: string, args: unknown): Promise<McpCallResult>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Best-effort activity logging: never throws into the tool result. */
function recordCall(
  ctx: McpContext,
  workspaceId: string | undefined,
  toolName: string,
  status: 'success' | 'failed',
  detail: string,
): void {
  if (workspaceId === undefined) {
    return;
  }
  try {
    logActivity(ctx.db, {
      workspaceId,
      actorType: 'mcp_agent',
      actorId: ctx.actorId,
      action: `mcp.${toolName}`,
      status,
      summary: detail,
      metadata: { tool: toolName, workspace_id: workspaceId },
    });
  } catch (error) {
    // Foreign keys are ON: logging for an unknown workspace throws, and
    // that must never mask the tool's own result (R17 is best-effort
    // here; the caller's own audit trail is the tool result itself).
    console.error(`dmad-mcp: activity log write failed: ${errorMessage(error)}`);
  }
}

function candidateWorkspaceId(args: unknown): string | undefined {
  if (
    typeof args === 'object' &&
    args !== null &&
    !Array.isArray(args) &&
    typeof (args as Record<string, unknown>).workspace_id === 'string'
  ) {
    return (args as Record<string, unknown>).workspace_id as string;
  }
  return undefined;
}

export function createMcpRegistry(ctx: McpContext): McpRegistry {
  const byName = new Map(TOOL_DEFINITIONS.map((def) => [def.name, def]));

  return {
    definitions: TOOL_DEFINITIONS,

    listTools() {
      return TOOL_DEFINITIONS.map((def) => ({
        name: def.name,
        description: def.description,
        inputSchema: def.inputJsonSchema,
      }));
    },

    async callTool(name: string, args: unknown): Promise<McpCallResult> {
      const def = byName.get(name);
      if (def === undefined) {
        return {
          content: [{ type: 'text', text: `unknown tool: ${name}` }],
          isError: true,
        };
      }
      const workspaceId = candidateWorkspaceId(args);
      try {
        const input = def.parser.parse(args);
        const parsedWorkspaceId = (input as { workspace_id: string })
          .workspace_id;
        if (
          ctx.authorizedWorkspaceId !== undefined &&
          parsedWorkspaceId !== ctx.authorizedWorkspaceId
        ) {
          throw new McpAuthorizationError(parsedWorkspaceId);
        }
        if (
          ctx.authorizedScopes !== undefined &&
          !hasScope(ctx.authorizedScopes, def.requiredScope)
        ) {
          throw new McpScopeError(name, def.requiredScope);
        }
        const output = await def.execute(ctx, input);
        recordCall(
          ctx,
          parsedWorkspaceId,
          name,
          'success',
          `MCP tool ${name} succeeded`,
        );
        return {
          content: [
            { type: 'text', text: JSON.stringify(output) },
          ],
          structuredContent: output,
        };
      } catch (error) {
        recordCall(
          ctx,
          workspaceId,
          name,
          'failed',
          `MCP tool ${name} failed: ${errorMessage(error)}`,
        );
        return {
          content: [{ type: 'text', text: errorMessage(error) }],
          isError: true,
        };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Minimal JSON-RPC 2.0 dispatch (initialize / ping / tools/list / tools/call)
// ---------------------------------------------------------------------------

export interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: { code: number; message: string };
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNotification(message: JsonRpcRequest): boolean {
  return message.id === undefined || message.id === null;
}

/**
 * Handle one decoded JSON-RPC message. Returns null for notifications
 * (no response) and for malformed messages without an id.
 */
export async function handleJsonRpcMessage(
  ctx: McpContext,
  message: unknown,
): Promise<JsonRpcResponse | null> {
  const registry = createMcpRegistry(ctx);
  if (!isRecord(message)) {
    return null;
  }
  const request = message as JsonRpcRequest;
  const id =
    typeof request.id === 'string' || typeof request.id === 'number'
      ? request.id
      : null;
  if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    if (id === null) {
      return null;
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'invalid Request object' },
    };
  }
  const method = request.method;
  if (method.startsWith('notifications/')) {
    return null;
  }
  if (isNotification(request)) {
    // Requests without an id are notifications by definition, except the
    // methods above which are already handled; anything else with no id
    // gets no response.
    if (method !== 'initialize' && !method.startsWith('tools/') && method !== 'ping') {
      return null;
    }
  }

  if (method === 'initialize') {
    const result = {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    };
    return id === null
      ? null
      : { jsonrpc: '2.0', id, result };
  }

  if (method === 'ping') {
    return id === null ? null : { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    const result = { tools: registry.listTools() };
    return id === null ? null : { jsonrpc: '2.0', id, result };
  }

  if (method === 'tools/call') {
    if (!isRecord(request.params) || typeof request.params.name !== 'string') {
      return id === null
        ? null
        : {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: 'tools/call params must include a tool name',
            },
          };
    }
    const result = await registry.callTool(
      request.params.name,
      request.params.arguments ?? {},
    );
    return id === null ? null : { jsonrpc: '2.0', id, result };
  }

  return id === null
    ? null
    : {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `method not found: ${method}` },
      };
}

/**
 * In-memory JSON-RPC transport for tests. This simulates the JSON-RPC
 * layer only — it is NOT the SDK's InMemoryTransport, which lives in
 * @modelcontextprotocol/sdk and is exercised by the Chief after the
 * central install (see sdk-adapter.ts and the P10 notes).
 */
export class LocalJsonRpcTransport {
  readonly #ctx: McpContext;

  constructor(ctx: McpContext) {
    this.#ctx = ctx;
  }

  /** Send one request message and await its response (null for notifications). */
  async request(message: unknown): Promise<JsonRpcResponse | null> {
    return handleJsonRpcMessage(this.#ctx, message);
  }

  /** Send a notification; no response is ever returned. */
  async notify(message: unknown): Promise<null> {
    await handleJsonRpcMessage(this.#ctx, message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// HTTP Bearer API-key verification (Streamable HTTP transport)
// ---------------------------------------------------------------------------

export interface ApiKeyVerification {
  keyId: string;
  workspaceId: string;
  /** Scopes from the key's stored scopes_json (empty = unrestricted). */
  scopes: string[];
}

export type ApiKeyVerifier = (
  db: AppDatabase,
  bearerToken: string,
) => ApiKeyVerification | null;

/**
 * Default verifier: the presented token's SHA-256 hex must equal a stored
 * `api_keys.key_hash`. Scopes are read from the key's `scopes_json`
 * with the shared @dmad/core parser (the same rule P7's verifyApiKey
 * applies) and enforced by the registry against each tool's
 * `requiredScope`. The workspace scoping in the registry remains the
 * enforced boundary for which workspace a key may touch.
 */
export function createDefaultApiKeyVerifier(): ApiKeyVerifier {
  return (db, bearerToken) => {
    const hash = sha256Hex(bearerToken);
    const row = db.$client
      .prepare(
        'SELECT id, workspace_id, scopes_json FROM api_keys WHERE key_hash = ?',
      )
      .get(hash) as
      | { id: string; workspace_id: string; scopes_json: string | null }
      | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      keyId: row.id,
      workspaceId: row.workspace_id,
      scopes: parseScopesJson(row.scopes_json),
    };
  };
}
