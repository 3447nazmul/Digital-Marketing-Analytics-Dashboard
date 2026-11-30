/**
 * Shared types for the MCP server (P10).
 *
 * NOTE ON DEPENDENCIES: apps/mcp must not import 'zod' directly — zod is
 * not a dependency of @dmad/mcp. All input validation rides on the frozen
 * Zod schemas exported by @dmad/core (their `.parse()` methods carry the
 * zod runtime with them). The two tools whose inputs have no frozen
 * schema validate with small hand-written parsers in their own files.
 * The SDK adapter (sdk-adapter.ts) reaches zod only through a dynamic
 * import, so this package still typechecks and tests without the MCP SDK
 * or a direct zod dependency installed.
 */
import type { AppDatabase } from '@dmad/core';
import type { GeminiClient, PdfBrowserFactory } from '@dmad/core';

/**
 * Everything a tool handler needs. All dependencies are injected so tests
 * never touch the network, a real Gemini key, or a real browser.
 */
export interface McpContext {
  db: AppDatabase;
  /** Actor recorded in the activity log for MCP calls (R17). */
  actorId: string;
  /** Injected Gemini client (P5). Absent means P5's environment client. */
  gemini?: GeminiClient;
  /** Injected PDF browser factory (P6). Absent means the Playwright default. */
  browserFactory?: PdfBrowserFactory;
  /** Directory for rendered PDFs. Absent means P6's default (<cwd>/reports). */
  pdfDir?: string;
  /**
   * Workspace a verified HTTP Bearer key is scoped to. When set, every
   * tool call for a different workspace is rejected before its handler
   * runs. Undefined means local stdio trust (the owner on their own
   * machine) — no key scoping applies.
   */
  authorizedWorkspaceId?: string;
  /**
   * Scopes of the verified HTTP Bearer key, in P7's
   * `<resource>:read|write` vocabulary (shared via @dmad/core
   * `hasScope`). When set, every tool call is checked against the
   * tool's `requiredScope` before its handler runs; an empty list (or
   * `*`) means unrestricted, matching the REST layer. Undefined means
   * local stdio trust — no scope check applies.
   */
  authorizedScopes?: string[];
}

/** Thrown when a verified API key is used for a workspace it is not scoped to. */
export class McpAuthorizationError extends Error {
  readonly workspaceId: string;

  constructor(workspaceId: string) {
    super(`api key is not authorized for workspace: ${workspaceId}`);
    this.name = 'McpAuthorizationError';
    this.workspaceId = workspaceId;
  }
}

/** Thrown when a verified API key lacks the scope a tool requires. */
export class McpScopeError extends Error {
  readonly toolName: string;
  readonly requiredScope: string;

  constructor(toolName: string, requiredScope: string) {
    super(
      `api key lacks required scope: ${requiredScope} for tool: ${toolName}`,
    );
    this.name = 'McpScopeError';
    this.toolName = toolName;
    this.requiredScope = requiredScope;
  }
}

/** One MCP `content` block (text only — this server never returns images). */
export interface McpTextContent {
  type: 'text';
  text: string;
}

/** The result of one `tools/call`, in MCP `CallToolResult` shape. */
export interface McpCallResult {
  content: McpTextContent[];
  /** The same payload as structured JSON, when the call succeeded. */
  structuredContent?: unknown;
  /** True when the call failed: `content` then carries the error message. */
  isError?: boolean;
}

/**
 * A parser for one tool's input. Frozen Zod schemas satisfy this shape
 * directly (their `.parse()` throws on invalid input); hand-written
 * parsers in tools with no frozen schema do the same by contract.
 */
export interface ToolParser<Input> {
  parse: (input: unknown) => Input;
}

/**
 * One MCP tool: its wire contract plus its handler. `inputJsonSchema`
 * is the JSON Schema advertised by `tools/list`; it is hand-written per
 * tool and cross-checked against the parser by tests (see
 * mcp-transport.test.ts), because the SDK's own schema conversion is
 * only available once @modelcontextprotocol/sdk is installed.
 *
 * Output is deliberately unconstrained: concrete output object types
 * have no index signature and are not assignable to
 * Record<string, unknown>. Callers that need a plain object cast from
 * `unknown` explicitly.
 */
export interface ToolDefinition<Input, Output> {
  name: string;
  description: string;
  parser: ToolParser<Input>;
  inputJsonSchema: Record<string, unknown>;
  /**
   * P7 scope the caller's API key must hold, in the shared
   * `<resource>:read|write` vocabulary — exactly the scope the REST
   * equivalent requires. Enforced by the registry when the context
   * carries `authorizedScopes`.
   */
  requiredScope: string;
  execute: (ctx: McpContext, input: Input) => Promise<Output>;
}
