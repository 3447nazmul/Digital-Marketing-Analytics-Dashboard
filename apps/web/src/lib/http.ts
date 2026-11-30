/**
 * Shared HTTP helpers for /api/v1/* route handlers.
 *
 * Route handlers use the web-standard Request/Response types (no
 * next/server import) so they can be invoked directly in Vitest with
 * plain Request objects. The only file that imports next/server is
 * src/middleware.ts (Edge runtime, presence-only check).
 */
import { z } from 'zod';
import {
  AlertAlreadyResolvedError,
  AlertNotFoundError,
  CsvFileError,
  CsvImportRejectedError,
  DemoRealMismatchError,
  InvalidReportSnapshotError,
  ManualEntryValidationError,
  RecommendationAlreadyDecidedError,
  RecommendationNotFoundError,
  ReportNotFoundError,
  WorkspaceNotFoundError,
  errorResponseSchema,
  getDefaultGeminiClient,
  type AppDatabase,
  type GeminiClient,
  type PdfBrowserFactory,
  type ErrorResponse,
} from '@dmad/core';
import { getRequestDb } from './db';
import { SessionSecretMissingError, UserExistsError } from './auth';
import {
  WebhookEncryptionKeyInvalidError,
  WebhookEncryptionKeyMissingError,
} from './secrets';

/**
 * Test seams for route handlers. Production route files pass no deps
 * (or an empty object); tests inject an isolated database, a fake
 * Gemini client, and/or a fake PDF browser factory.
 */
export interface RouteDeps {
  db?: AppDatabase;
  gemini?: GeminiClient;
  browserFactory?: PdfBrowserFactory;
}

/** Resolve the database: injected test DB, else the migrated request singleton. */
export function resolveDb(deps?: RouteDeps): AppDatabase {
  return deps?.db ?? getRequestDb();
}

/** Resolve the Gemini client: injected fake, else the environment client. */
export function resolveGemini(deps?: RouteDeps): GeminiClient {
  return deps?.gemini ?? getDefaultGeminiClient();
}

/** An error that maps directly onto an HTTP status + error body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, 'bad_request', message, details);
}

export function unauthorized(message = 'Authentication required'): ApiError {
  return new ApiError(401, 'unauthorized', message);
}

export function forbidden(message = 'Access denied'): ApiError {
  return new ApiError(403, 'forbidden', message);
}

export function notFound(message = 'Not found'): ApiError {
  return new ApiError(404, 'not_found', message);
}

export function conflict(message: string): ApiError {
  return new ApiError(409, 'conflict', message);
}

/** JSON success response. */
export function jsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

/** Map any thrown value onto a safe JSON error response (R19: never leak internals). */
export function errorToResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json(
      errorResponseSchema.parse({
        error: error.message,
        code: error.code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      }) satisfies ErrorResponse,
      { status: error.status },
    );
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      {
        error: 'Invalid request',
        code: 'validation_error',
        details: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      } satisfies ErrorResponse,
      { status: 400 },
    );
  }
  if (error instanceof WorkspaceNotFoundError) {
    return Response.json(
      { error: 'Workspace not found', code: 'not_found' } satisfies ErrorResponse,
      { status: 404 },
    );
  }
  if (
    error instanceof ReportNotFoundError ||
    error instanceof RecommendationNotFoundError ||
    error instanceof AlertNotFoundError
  ) {
    return Response.json(
      { error: 'Not found', code: 'not_found' } satisfies ErrorResponse,
      { status: 404 },
    );
  }
  if (
    error instanceof RecommendationAlreadyDecidedError ||
    error instanceof AlertAlreadyResolvedError
  ) {
    return Response.json(
      { error: error.message, code: 'conflict' } satisfies ErrorResponse,
      { status: 409 },
    );
  }
  if (
    error instanceof CsvFileError ||
    error instanceof CsvImportRejectedError ||
    error instanceof ManualEntryValidationError ||
    error instanceof InvalidReportSnapshotError
  ) {
    return Response.json(
      {
        error: error.message,
        code: 'bad_request',
        ...(error instanceof CsvImportRejectedError
          ? {
              details: error.rejected.slice(0, 20).map((row) => ({
                line: row.lineNumber,
                message: row.message,
              })),
            }
          : {}),
      } satisfies ErrorResponse,
      { status: 400 },
    );
  }
  if (error instanceof DemoRealMismatchError) {
    // A server-side invariant failure, never a client error detail.
    return Response.json(
      { error: 'Internal error', code: 'internal_error' } satisfies ErrorResponse,
      { status: 500 },
    );
  }
  if (error instanceof UserExistsError) {
    return Response.json(
      { error: error.message, code: 'conflict' } satisfies ErrorResponse,
      { status: 409 },
    );
  }
  if (
    error instanceof WebhookEncryptionKeyMissingError ||
    error instanceof WebhookEncryptionKeyInvalidError
  ) {
    // Messages name only the env var; no secret material is ever included.
    return Response.json(
      { error: error.message, code: 'server_misconfigured' } satisfies ErrorResponse,
      { status: 500 },
    );
  }
  if (error instanceof SessionSecretMissingError) {
    return Response.json(
      { error: error.message, code: 'server_misconfigured' } satisfies ErrorResponse,
      { status: 500 },
    );
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  ) {
    // Safety net for unique violations that escape a route-level
    // handler (e.g. a slug race): a conflict, never a 500.
    return Response.json(
      {
        error: 'A record with these unique values already exists',
        code: 'conflict',
      } satisfies ErrorResponse,
      { status: 409 },
    );
  }
  return Response.json(
    { error: 'Internal error', code: 'internal_error' } satisfies ErrorResponse,
    { status: 500 },
  );
}

/**
 * Parse a JSON request body. Throws a 400 ApiError on empty or malformed
 * JSON instead of leaking the parser's message.
 */
export async function parseJsonBody<T>(req: Request): Promise<T> {
  const text = await req.text();
  if (text.trim() === '') {
    throw badRequest('Request body must not be empty');
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

/** Validate a parsed body against a Zod schema (ZodError -> 400). */
export function validateBody<T>(schema: z.ZodType<T>, body: unknown): T {
  return schema.parse(body);
}

/** Validate URL query params against a Zod schema (ZodError -> 400). */
export function validateQuery<T>(schema: z.ZodType<T>, req: Request): T {
  const params = new URL(req.url).searchParams;
  const entries: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (entries[key] === undefined) {
      entries[key] = value;
    }
  }
  return schema.parse(entries);
}
