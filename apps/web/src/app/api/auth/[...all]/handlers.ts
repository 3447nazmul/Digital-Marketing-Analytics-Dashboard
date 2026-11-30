/**
 * Session auth routes: POST /api/auth/signup, /sign-in, /sign-out,
 * /users and GET /api/auth/session.
 *
 * These routes are intentionally NOT under /api/v1 (the Edge
 * middleware matcher covers /api/v1/* only) and they use the minimal
 * session layer in lib/auth.ts — not Better Auth (see the deviation
 * note at the top of lib/auth.ts: the frozen schema has no
 * session/account/verification tables).
 *
 * Signup is bootstrap-only: it succeeds only while no user exists
 * yet, creating the owner. Further users are created by an
 * owner-role session via POST /api/auth/users.
 */
import { z } from 'zod';
import {
  MIN_PASSWORD_LENGTH,
  authenticateRequest,
  clearSessionCookieHeader,
  countUsers,
  cookiesAreSecure,
  createSessionToken,
  createUser,
  getSessionSecret,
  getUserById,
  isOwnerSession,
  requireAuth,
  sessionCookieHeader,
  verifyPassword,
} from '../../../../lib/auth';
import {
  ApiError,
  errorToResponse,
  jsonResponse,
  parseJsonBody,
  resolveDb,
  type RouteDeps,
} from '../../../../lib/http';

const signupSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).optional(),
  password: z.string().min(MIN_PASSWORD_LENGTH),
});

const signInSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).optional(),
  password: z.string().min(MIN_PASSWORD_LENGTH),
  role: z.enum(['owner', 'client']),
});

function publicUser(user: {
  id: string;
  email: string;
  name: string | null;
  role: string;
}): { id: string; email: string; name: string | null; role: string } {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

export async function handleAuthPost(
  req: Request,
  segments: string[],
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const [action] = segments;
    if (action === 'signup') {
      const body = signupSchema.parse(await parseJsonBody(req));
      if (countUsers(db) > 0) {
        throw new ApiError(
          403,
          'forbidden',
          'An owner already exists. Ask the owner to create your account.',
        );
      }
      const user = createUser(db, { ...body, role: 'owner' });
      const token = createSessionToken(user.id, getSessionSecret());
      const res = jsonResponse({ user: publicUser(user) }, 201);
      res.headers.set(
        'Set-Cookie',
        sessionCookieHeader(token, cookiesAreSecure()),
      );
      return res;
    }
    if (action === 'sign-in') {
      const body = signInSchema.parse(await parseJsonBody(req));
      const row = db.$client
        .prepare('SELECT id, password_hash FROM users WHERE email = ?')
        .get(body.email) as
        | { id: string; password_hash: string | null }
        | undefined;
      if (
        row === undefined ||
        !verifyPassword(body.password, row.password_hash)
      ) {
        throw new ApiError(401, 'unauthorized', 'Invalid email or password');
      }
      const user = getUserById(db, row.id);
      if (user === null) {
        throw new ApiError(401, 'unauthorized', 'Invalid email or password');
      }
      const token = createSessionToken(user.id, getSessionSecret());
      const res = jsonResponse({ user: publicUser(user) });
      res.headers.set(
        'Set-Cookie',
        sessionCookieHeader(token, cookiesAreSecure()),
      );
      return res;
    }
    if (action === 'sign-out') {
      const res = jsonResponse({ ok: true });
      res.headers.set(
        'Set-Cookie',
        clearSessionCookieHeader(cookiesAreSecure()),
      );
      return res;
    }
    if (action === 'users') {
      const auth = requireAuth(db, req);
      if (!isOwnerSession(auth)) {
        throw new ApiError(403, 'forbidden', 'Only owners can create users');
      }
      const body = createUserSchema.parse(await parseJsonBody(req));
      const user = createUser(db, body);
      return jsonResponse({ user: publicUser(user) }, 201);
    }
    throw new ApiError(404, 'not_found', 'Unknown auth action');
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function handleAuthGet(
  req: Request,
  segments: string[],
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const [action] = segments;
    if (action === 'session') {
      const auth = authenticateRequest(db, req);
      if (auth === null || auth.kind !== 'session') {
        throw new ApiError(401, 'unauthorized', 'No active session');
      }
      const user = getUserById(db, auth.userId);
      if (user === null) {
        throw new ApiError(401, 'unauthorized', 'No active session');
      }
      return jsonResponse({ user: publicUser(user) });
    }
    throw new ApiError(404, 'not_found', 'Unknown auth action');
  } catch (error) {
    return errorToResponse(error);
  }
}

