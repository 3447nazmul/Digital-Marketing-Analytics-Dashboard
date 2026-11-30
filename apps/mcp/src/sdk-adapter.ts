/**
 * SDK adapter — VERIFIED 2026-11-29 (Chief) against the installed
 * @modelcontextprotocol/sdk 1.32.2: loadMcpSdk loads the real SDK +
 * zod, all 8 tools register on a real McpServer, a real Client lists
 * them over InMemoryTransport, and a tool call dispatches end-to-end
 * (smoke run SMOKE-ALL-GREEN; script removed after the run). The
 * Streamable HTTP path (serveHttp) is VERIFIED live by
 * tests/unit/mcp-http-live.test.ts: initialize handshake, tools/list,
 * a real tools/call, scope denial, 401 paths, and session scope
 * binding, all over loopback HTTP.
 *
 * This module binds the SDK-free registry (server.ts) to the real MCP
 * transports (stdio + Streamable HTTP). Every import here is dynamic
 * with a non-literal specifier, so this file typechecks and the package
 * tests without the SDK present.
 *
 * Design notes:
 * - The registry re-validates every call with the frozen parsers, so the
 *   Zod shapes registered here are only the SDK's first-pass validation.
 * - HTTP Bearer verification happens in OUR wrapper before the SDK ever
 *   sees the request; the verified workspace id and scopes travel in
 *   the context (`authorizedWorkspaceId`, `authorizedScopes`) and the
 *   registry rejects other workspaces and out-of-scope tools. Sessions
 *   are bound to the creating key's workspace AND scopes.
 * - Stdio mode is local trust: the owner on their own machine, no key.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  createDefaultApiKeyVerifier,
  createMcpRegistry,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type ApiKeyVerifier,
  type McpRegistry,
} from './server';
import type { McpContext } from './tools/types';

/** Thrown when the MCP SDK (or zod) cannot be dynamically imported. */
export class McpSdkNotInstalledError extends Error {
  constructor() {
    super(
      '@modelcontextprotocol/sdk is not installed. Run the central install ' +
        '(see REQUIRED-DEPS in the P10 build notes) or inject an importer in tests.',
    );
    this.name = 'McpSdkNotInstalledError';
  }
}

/** Import-by-name, injectable so tests can simulate a missing SDK. */
export type ModuleImporter = (specifier: string) => Promise<unknown>;

const defaultImporter: ModuleImporter = (specifier: string) =>
  // Non-literal specifier: TypeScript cannot statically resolve the
  // not-yet-installed SDK, so the import stays dynamic and untyped.
  import(specifier) as Promise<unknown>;

/** Structural view of the SDK pieces this adapter uses. */
interface SdkModule {
  McpServer: new (options: { name: string; version: string }) => McpServerLike;
  StdioServerTransport: new () => TransportLike;
  StreamableHTTPServerTransport: new (options: {
    sessionIdGenerator?: () => string;
    onsessioninitialized?: (sessionId: string) => void;
  }) => HttpTransportLike;
}

interface McpServerLike {
  tool: (
    name: string,
    description: string,
    shape: Record<string, unknown>,
    handler: (
      args: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>,
  ) => void;
  connect: (transport: TransportLike | HttpTransportLike) => Promise<void>;
  close: () => Promise<void>;
}

interface TransportLike {
  close?: () => Promise<void>;
}

interface HttpTransportLike extends TransportLike {
  sessionId?: string;
  handleRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    parsedBody?: unknown,
  ) => Promise<void>;
}

interface ZodModule {
  z: {
    object: (shape: Record<string, unknown>) => { shape: Record<string, unknown> };
    string: () => {
      min: (len: number) => unknown;
    };
    number: () => {
      int: () => { min: (n: number) => { max: (n: number) => { optional: () => unknown } } };
    };
    enum: (values: readonly string[]) => { optional: () => unknown };
  };
}

function asSdkModule(value: unknown): SdkModule {
  const record = value as Record<string, unknown>;
  if (
    typeof record.McpServer !== 'function' ||
    typeof record.StdioServerTransport !== 'function' ||
    typeof record.StreamableHTTPServerTransport !== 'function'
  ) {
    throw new McpSdkNotInstalledError();
  }
  return value as SdkModule;
}

/**
 * Load the SDK + zod through the importer. Throws
 * McpSdkNotInstalledError when either import fails or the expected
 * exports are absent.
 */
export async function loadMcpSdk(
  importer: ModuleImporter = defaultImporter,
): Promise<{ sdk: SdkModule; zod: ZodModule }> {
  let sdkValue: unknown;
  let zodValue: unknown;
  try {
    sdkValue = await importer('@modelcontextprotocol/sdk/server/mcp.js');
  } catch {
    throw new McpSdkNotInstalledError();
  }
  try {
    const stdioValue = await importer(
      '@modelcontextprotocol/sdk/server/stdio.js',
    );
    const httpValue = await importer(
      '@modelcontextprotocol/sdk/server/streamableHttp.js',
    );
    const merged = {
      ...(sdkValue as Record<string, unknown>),
      ...(stdioValue as Record<string, unknown>),
      ...(httpValue as Record<string, unknown>),
    };
    zodValue = await importer('zod');
    const zodRecord = zodValue as Record<string, unknown>;
    if (typeof zodRecord.z !== 'object' || zodRecord.z === null) {
      throw new McpSdkNotInstalledError();
    }
    return { sdk: asSdkModule(merged), zod: zodValue as ZodModule };
  } catch (error) {
    if (error instanceof McpSdkNotInstalledError) {
      throw error;
    }
    throw new McpSdkNotInstalledError();
  }
}

/**
 * Register every tool on an SDK server instance. Shapes come from the
 * frozen schemas' `.shape` where one exists; the two hand-parsed tools
 * get equivalent shapes built with the dynamically imported zod. The
 * registry re-validates regardless, so a shape drift here can only ever
 * make the SDK reject earlier — never admit an invalid call.
 */
export function registerToolsWithSdk(
  server: McpServerLike,
  registry: McpRegistry,
  zod: ZodModule,
): void {
  for (const def of registry.definitions) {
    let shape: Record<string, unknown>;
    if (def.name === 'anomaly_report') {
      shape = zod.z.object({
        workspace_id: zod.z.string().min(1),
        lookback_days: zod.z.number().int().min(1).max(365).optional(),
        severity: zod.z.enum(['info', 'warning', 'critical']).optional(),
      }).shape;
    } else if (def.name === 'get_recommendations') {
      shape = zod.z.object({
        workspace_id: zod.z.string().min(1),
        status: zod.z
          .enum(['draft', 'approved', 'rejected', 'executed_manually'])
          .optional(),
      }).shape;
    } else {
      // Frozen Zod schemas expose their raw shape at runtime; the
      // registry's parser is the same schema object.
      const parser = def.parser as unknown as {
        shape?: Record<string, unknown>;
      };
      if (parser.shape === undefined) {
        throw new Error(
          `MCP tool ${def.name} has no Zod shape for SDK registration`,
        );
      }
      shape = parser.shape;
    }
    server.tool(def.name, def.description, shape, async (args) => {
      const result = await registry.callTool(def.name, args);
      return {
        content: result.content,
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
        ...(result.isError === true ? { isError: true } : {}),
      };
    });
  }
}

/** Serve the registry over stdio (local agents: Claude Code, Cursor, Gemini CLI). */
export async function serveStdio(
  ctx: McpContext,
  importer: ModuleImporter = defaultImporter,
): Promise<void> {
  const { sdk, zod } = await loadMcpSdk(importer);
  const server = new sdk.McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });
  registerToolsWithSdk(server, createMcpRegistry(ctx), zod);
  await server.connect(new sdk.StdioServerTransport());
  const shutdown = async (): Promise<void> => {
    await server.close();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

/**
 * Serve the registry over Streamable HTTP with Bearer API-key auth.
 * One transport per session id; sessions are created on the first POST
 * and closed on DELETE. Auth runs before the SDK sees the request.
 */
export interface HttpServerHandle {
  /** Port the server is actually bound to (differs from `port` when 0 was passed). */
  port: number;
  /** Stop accepting connections and close the server. */
  close: () => Promise<void>;
}

export async function serveHttp(
  ctx: McpContext,
  options: {
    port?: number;
    host?: string;
    path?: string;
    verifier?: ApiKeyVerifier;
  } = {},
  importer: ModuleImporter = defaultImporter,
): Promise<HttpServerHandle> {
  const { sdk, zod } = await loadMcpSdk(importer);
  const port = options.port ?? 3001;
  const host = options.host ?? '127.0.0.1';
  const path = options.path ?? '/mcp';
  const verifier = options.verifier ?? createDefaultApiKeyVerifier();
  // Each session is bound to the workspace AND the scopes of the key
  // that created it: a different key presenting the same session id is
  // rejected, so one session can never serve two workspaces or inherit
  // another key's permissions.
  const sessions = new Map<
    string,
    { transport: HttpTransportLike; workspaceId: string; scopes: string[] }
  >();

  const readJsonBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise((resolvePromise, rejectPromise) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (chunks.length === 0) {
          resolvePromise(undefined);
          return;
        }
        try {
          resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (error) {
          rejectPromise(error);
        }
      });
      req.on('error', rejectPromise);
    });

  const httpServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? host}`);
      if (url.pathname !== path) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      const authorization = req.headers.authorization ?? '';
      const token = authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : '';
      const verification =
        token === '' ? null : verifier(ctx.db, token);
      if (verification === null) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'missing or invalid bearer token' }));
        return;
      }
      const scopedCtx: McpContext = {
        ...ctx,
        authorizedWorkspaceId: verification.workspaceId,
        authorizedScopes: verification.scopes,
      };
      const sessionId = req.headers['mcp-session-id'];
      const sessionKey =
        typeof sessionId === 'string' ? sessionId : undefined;

      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const existing =
          sessionKey === undefined ? undefined : sessions.get(sessionKey);
        if (existing !== undefined && existing.workspaceId !== verification.workspaceId) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ error: 'session belongs to a different workspace' }),
          );
          return;
        }
        // The registry (and its scope check) is bound at session
        // creation, so a session is also bound to the creating key's
        // scopes: a different-scoped key for the same workspace must
        // start its own session rather than inherit the first key's
        // permissions. Scope order is irrelevant; compare as sets.
        if (
          existing !== undefined &&
          (existing.scopes.length !== verification.scopes.length ||
            existing.scopes.some((s) => !verification.scopes.includes(s)))
        ) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'session belongs to a key with different scopes',
            }),
          );
          return;
        }
        let transport = existing?.transport;
        if (transport === undefined) {
          const scopedRegistry = createMcpRegistry(scopedCtx);
          const server = new sdk.McpServer({
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          });
          registerToolsWithSdk(server, scopedRegistry, zod);
          const created: HttpTransportLike =
            new sdk.StreamableHTTPServerTransport({
              sessionIdGenerator: () => randomUUID(),
              onsessioninitialized: (id: string) => {
                sessions.set(id, {
                  transport: created,
                  workspaceId: verification.workspaceId,
                  scopes: verification.scopes,
                });
              },
            });
          transport = created;
          await server.connect(transport);
        }
        await transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        const existing =
          sessionKey === undefined ? undefined : sessions.get(sessionKey);
        if (
          existing === undefined ||
          existing.workspaceId !== verification.workspaceId
        ) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown session id' }));
          return;
        }
        const transport = existing.transport;
        if (req.method === 'DELETE') {
          await transport.close?.();
          if (transport.sessionId !== undefined) {
            sessions.delete(transport.sessionId);
          }
          res.writeHead(200);
          res.end();
          return;
        }
        await transport.handleRequest(req, res);
        return;
      }

      res.writeHead(405, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'method not allowed' }));
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
      }
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });

  await new Promise<void>((resolvePromise) => {
    httpServer.listen(port, host, () => resolvePromise());
  });
  const address = httpServer.address();
  const boundPort =
    typeof address === 'object' && address !== null ? address.port : port;
  const shutdown = (): void => {
    httpServer.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) => {
        httpServer.close((error) => {
          if (error !== undefined && error !== null) {
            rejectPromise(error);
          } else {
            resolvePromise();
          }
        });
      }),
  };
}
