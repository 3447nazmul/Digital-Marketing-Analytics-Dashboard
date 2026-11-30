/**
 * Authentication and authorization for /api/v1/*.
 *
 * DEVIATION FROM THE NEON PLAN (documented, deliberate): the plan's
 * section 1 specifies Better Auth with its Drizzle SQLite adapter.
 * That adapter cannot work against the frozen P1 schema: better-auth
 * 1.7.29 requires `session`, `account`, and `verification` tables
 * (verified in the installed better-auth dist: core models are user /
 * session / account / verification), and the frozen schema has only
 * `users` — no session/account/verification tables — while
 * email/password credentials in better-auth live in the `account`
 * table, not in `users.password_hash`. Adding those tables would be a
 * frozen-schema change, which P7 is forbidden to make. This module
 * therefore implements the minimal session layer directly on the
 * frozen tables:
 *
 * - Passwords: scrypt hashes stored in users.password_hash.
 * - Sessions: stateless HMAC-SHA256 signed cookies (no session table
 *   needed; the cookie carries user id + expiry, verified with
 *   DMAD_SESSION_SECRET). Nothing session-shaped is stored server-side.
 * - API keys: the frozen api_keys table (SHA-256 hash stored, raw key
 *   returned exactly once at creation).
 *
 * No dependency on better-auth is used at runtime. The dependency
 * remains declared in apps/web/package.json for P8's client hooks; if
 * a future schema migration adds the better-auth tables, this module
 * can be revisited — until then this is the honest, working design.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  apiKeys,
  hasScope,
  logActivity,
  users,
  workspaceMembers,
  workspaces,
  type AppDatabase,
} from '@dmad/core';
import { ApiError, unauthorized } from './http';

// ---------------------------------------------------------------------------
// Passwords (scrypt)
// ---------------------------------------------------------------------------

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 64;
const SCRYPT_SALT_LEN = 16;

/** Minimum password length enforced at signup / user creation. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Hash a password: `scrypt$<salt hex>$<key hex>` with fixed scrypt
 * parameters. The format is versioned by the `scrypt` prefix so
 * parameters can change later without breaking stored hashes.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(SCRYPT_SALT_LEN);
  const key = scryptSync(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

/** Constant-time password check. False for null, empty, or malformed hashes. */
export function verifyPassword(password: string, stored: string | null): boolean {
  if (stored === null || stored === '') {
    return false;
  }
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const saltHex = parts[1];
  const keyHex = parts[2];
  if (saltHex === undefined || keyHex === undefined) {
    return false;
  }
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(keyHex, 'hex');
  if (salt.length !== SCRYPT_SALT_LEN || expected.length !== SCRYPT_KEY_LEN) {
    return false;
  }
  const actual = scryptSync(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------------
// Session cookies (stateless, HMAC-signed)
// ---------------------------------------------------------------------------

export const SESSION_COOKIE_NAME = 'dmad_session';
export const SESSION_COOKIE_VERSION = 'dmad1';
/** Sessions live 7 days. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class SessionSecretMissingError extends Error {
  constructor() {
    super(
      'DMAD_SESSION_SECRET is not set: session authentication is unavailable. ' +
        'Set a random secret in the environment (see .env.example).',
    );
    this.name = 'SessionSecretMissingError';
  }
}

/** Read the session signing secret from the environment. Throws when unset. */
export function getSessionSecret(): string {
  const secret = process.env.DMAD_SESSION_SECRET;
  if (secret === undefined || secret === '') {
    throw new SessionSecretMissingError();
  }
  return secret;
}

function base64urlEncode(data: Buffer | string): string {
  const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return buffer
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function base64urlDecode(text: string): Buffer {
  const padded = text.replaceAll('-', '+').replaceAll('_', '/');
  return Buffer.from(padded, 'base64');
}

/**
 * Create a signed session token for a user id. The payload carries only
 * the user id and an expiry timestamp — no roles or permissions, which
 * are always re-read from the database per request.
 */
export function createSessionToken(
  userId: string,
  secret: string,
  options: { ttlMs?: number; now?: number } = {},
): string {
  const now = options.now ?? Date.now();
  const payload = base64urlEncode(
    JSON.stringify({ uid: userId, exp: now + (options.ttlMs ?? SESSION_TTL_MS) }),
  );
  const signature = base64urlEncode(
    createHmac('sha256', secret)
      .update(`${SESSION_COOKIE_VERSION}.${payload}`)
      .digest(),
  );
  return `${SESSION_COOKIE_VERSION}.${payload}.${signature}`;
}

/** Verify a session token. Returns the user id, or null when invalid/expired. */
export function verifySessionToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): { userId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== SESSION_COOKIE_VERSION) {
    return null;
  }
  const payload = parts[1];
  const signature = parts[2];
  if (payload === undefined || signature === undefined) {
    return null;
  }
  const expected = createHmac('sha256', secret)
    .update(`${SESSION_COOKIE_VERSION}.${payload}`)
    .digest();
  const presented = base64urlDecode(signature);
  if (presented.length !== expected.length) {
    return null;
  }
  if (!timingSafeEqual(presented, expected)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(base64urlDecode(payload).toString('utf8')) as unknown;
  } catch {
    return null;
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as { uid?: unknown }).uid !== 'string' ||
    typeof (parsed as { exp?: unknown }).exp !== 'number'
  ) {
    return null;
  }
  const { uid, exp } = parsed as { uid: string; exp: number };
  if (uid === '' || exp <= now) {
    return null;
  }
  return { userId: uid };
}

/** Parse the session cookie value out of a Cookie header (null when absent). */
export function parseSessionCookie(cookieHeader: string | null): string | null {
  if (cookieHeader === null || cookieHeader === '') {
    return null;
  }
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE_NAME) {
      return rest.join('=').trim();
    }
  }
  return null;
}

/** Set-Cookie header value for a fresh session. */
export function sessionCookieHeader(token: string, secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

/** Set-Cookie header value that clears the session. */
export function clearSessionCookieHeader(secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

/** Cookies are Secure when the app runs behind HTTPS (production). */
export function cookiesAreSecure(): boolean {
  return process.env.NODE_ENV === 'production';
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export class UserExistsError extends Error {
  readonly email: string;

  constructor(email: string) {
    super(`A user already exists with email ${email}`);
    this.name = 'UserExistsError';
    this.email = email;
  }
}

export type UserRole = 'owner' | 'client';

export interface UserRecord {
  id: string;
  email: string;
  name: string | null;
  role: string;
  createdAt: string;
}

function toUserRecord(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.createdAt,
  };
}

export function findUserByEmail(db: AppDatabase, email: string): UserRecord | null {
  const row = db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .get();
  return row === undefined ? null : toUserRecord(row);
}

export function getUserById(db: AppDatabase, userId: string): UserRecord | null {
  const row = db.select().from(users).where(eq(users.id, userId)).get();
  return row === undefined ? null : toUserRecord(row);
}

export function countUsers(db: AppDatabase): number {
  const row = db.$client
    .prepare('SELECT COUNT(*) AS n FROM users')
    .get() as { n: number };
  return row.n;
}

/**
 * Create a user with a scrypt-hashed password. Throws UserExistsError on duplicate email. */
export function createUser(
  db: AppDatabase,
  input: { email: string; name?: string; password: string; role: UserRole },
): UserRecord {
  if (findUserByEmail(db, input.email) !== null) {
    throw new UserExistsError(input.email);
  }
  const id = randomUUID();
  db.insert(users)
    .values({
      id,
      email: input.email,
      name: input.name ?? null,
      passwordHash: hashPassword(input.password),
      role: input.role,
    })
    .run();
  const created = getUserById(db, id);
  if (created === null) {
    throw new Error('user insert did not persist');
  }
  return created;
}

// ---------------------------------------------------------------------------
// API keys (frozen api_keys table)
// ---------------------------------------------------------------------------

export const API_KEY_PREFIX = 'dmad_';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface CreatedApiKey {
  id: string;
  /** The raw key, returned exactly once at creation. Never stored. */
  key: string;
  keyPrefix: string;
  scopes: string[];
}

/** Create an API key for a workspace. The raw key is returned once and never stored. */
export function createApiKeyRecord(
  db: AppDatabase,
  workspaceId: string,
  name: string,
  scopes: string[],
): CreatedApiKey {
  const randomPart = randomBytes(24).toString('hex');
  const key = `${API_KEY_PREFIX}${randomPart}`;
  const keyPrefix = `${API_KEY_PREFIX}${randomPart.slice(0, 8)}`;
  const id = randomUUID();
  db.insert(apiKeys)
    .values({
      id,
      workspaceId,
      name,
      keyPrefix,
      keyHash: sha256Hex(key),
      scopesJson: JSON.stringify(scopes),
    })
    .run();
  return { id, key, keyPrefix, scopes };
}

export interface VerifiedApiKey {
  keyId: string;
  workspaceId: string;
  scopes: string[];
}

/** Verify a presented Bearer key. Updates last_used_at on success. */
export function verifyApiKey(
  db: AppDatabase,
  presented: string,
): VerifiedApiKey | null {
  if (!presented.startsWith(API_KEY_PREFIX)) {
    return null;
  }
  const row = db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, sha256Hex(presented)))
    .get();
  if (row === undefined) {
    return null;
  }
  db.update(apiKeys)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiKeys.id, row.id))
    .run();
  let scopes: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.scopesJson ?? '[]') as unknown;
    if (Array.isArray(parsed)) {
      scopes = parsed.filter(
        (entry): entry is string => typeof entry === 'string',
      );
    }
  } catch {
    scopes = [];
  }
  return { keyId: row.id, workspaceId: row.workspaceId, scopes };
}

// ---------------------------------------------------------------------------
// Request authentication + workspace authorization
// ---------------------------------------------------------------------------

export type AuthContext =
  | {
      kind: 'session';
      userId: string;
      email: string;
      role: string;
      actorType: 'user';
      actorId: string;
    }
  | {
      kind: 'api_key';
      keyId: string;
      workspaceId: string;
      scopes: string[];
      actorType: 'api_client';
      actorId: string;
    };

/**
 * Authenticate a request: session cookie first, then Bearer API key.
 * Returns null when neither credential is present or valid. When the
 * session secret is unset, cookie verification is skipped (Bearer
 * keys still work) instead of failing the whole request.
 */
export function authenticateRequest(
  db: AppDatabase,
  req: Request,
  options: { sessionSecret?: string } = {},
): AuthContext | null {
  const cookieToken = parseSessionCookie(req.headers.get('cookie'));
  if (cookieToken !== null) {
    let secret: string | null = options.sessionSecret ?? null;
    if (secret === null) {
      try {
        secret = getSessionSecret();
      } catch {
        secret = null;
      }
    }
    if (secret !== null) {
      const verified = verifySessionToken(cookieToken, secret);
      if (verified !== null) {
        const user = getUserById(db, verified.userId);
        if (user !== null) {
          return {
            kind: 'session',
            userId: user.id,
            email: user.email,
            role: user.role,
            actorType: 'user',
            actorId: user.id,
          };
        }
      }
    }
  }
  const authorization = req.headers.get('authorization');
  if (authorization !== null && authorization.startsWith('Bearer ')) {
    const verified = verifyApiKey(db, authorization.slice('Bearer '.length));
    if (verified !== null) {
      return {
        kind: 'api_key',
        keyId: verified.keyId,
        workspaceId: verified.workspaceId,
        scopes: verified.scopes,
        actorType: 'api_client',
        actorId: `api_key:${verified.keyId}`,
      };
    }
  }
  return null;
}

/** Scope check lives in @dmad/core (shared with the MCP server). */
export { hasScope } from '@dmad/core';

/**
 * Check whether an authenticated caller may access a workspace.
 * Ownership (workspaces.owner_id) and membership rows both grant
 * access; client_viewer members are read-only. API keys are bound to
 * exactly one workspace and need the required scope for the operation.
 * Returns false when the workspace row is missing (callers map that to
 * 404 before calling this, or treat false as 403 — see handlers).
 */
export function checkWorkspaceAccess(
  db: AppDatabase,
  auth: AuthContext,
  workspaceId: string,
  level: 'read' | 'write',
  requiredScope?: string,
): boolean {
  if (auth.kind === 'api_key') {
    if (auth.workspaceId !== workspaceId) {
      return false;
    }
    return requiredScope === undefined || hasScope(auth.scopes, requiredScope);
  }
  const workspace = db
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (workspace === undefined) {
    return false;
  }
  if (workspace.ownerId === auth.userId) {
    return true;
  }
  const memberRow = db.$client
    .prepare(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    )
    .get(workspaceId, auth.userId) as { role: string } | undefined;
  if (memberRow === undefined) {
    return false;
  }
  if (memberRow.role === 'owner') {
    return true;
  }
  // client_viewer (and any other member role) is read-only.
  return level === 'read';
}

/** True when the caller is an owner-role session user (never an API key). */
export function isOwnerSession(auth: AuthContext): boolean {
  return auth.kind === 'session' && auth.role === 'owner';
}

/** Authenticate or throw 401. */
export function requireAuth(
  db: AppDatabase,
  req: Request,
  options: { sessionSecret?: string } = {},
): AuthContext {
  const auth = authenticateRequest(db, req, options);
  if (auth === null) {
    throw unauthorized();
  }
  return auth;
}

export interface WorkspaceRow {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  isDemo: number;
  currency: string;
  timezone: string;
  monthlyBudgetCents: number | null;
  brandLogoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
  aiDataConsent: number;
  createdAt: string;
}

/** Load a workspace row, or null when missing. */
export function getWorkspaceRow(
  db: AppDatabase,
  workspaceId: string,
): WorkspaceRow | null {
  const row = db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  return row ?? null;
}

/**
 * Load a workspace and enforce access: 404 when the workspace does not
 * exist, 403 when the caller may not access it at the required level.
 * Returns the row for authorized callers.
 */
export function requireWorkspaceAccess(
  db: AppDatabase,
  auth: AuthContext,
  workspaceId: string,
  level: 'read' | 'write',
  requiredScope?: string,
): WorkspaceRow {
  const row = getWorkspaceRow(db, workspaceId);
  if (row === null) {
    throw new ApiError(404, 'not_found', 'Workspace not found');
  }
  if (!checkWorkspaceAccess(db, auth, workspaceId, level, requiredScope)) {
    throw new ApiError(403, 'forbidden', 'Access denied');
  }
  return row;
}

/** Append an activity-log entry for a successful API mutation (R17). */
export function logApiMutation(
  db: AppDatabase,
  auth: AuthContext,
  workspaceId: string,
  action: string,
  summary: string,
  metadata?: unknown,
): void {
  logActivity(db, {
    workspaceId,
    actorType: auth.actorType,
    actorId: auth.actorId,
    action,
    status: 'success',
    summary,
    metadata,
  });
}
