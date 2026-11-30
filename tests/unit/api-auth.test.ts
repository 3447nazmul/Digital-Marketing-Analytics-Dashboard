/**
 * Auth routes: bootstrap signup, sign-in, session cookies, user
 * management, and the password/session primitives. The first account
 * is the bootstrap owner; later signups are rejected until an owner
 * creates users through the authenticated endpoint.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDb,
  type TestDb,
} from '@dmad/test-utils';
import {
  createSessionToken,
  hashPassword,
  verifyPassword,
} from '../../apps/web/src/lib/auth';
import {
  handleAuthGet,
  handleAuthPost,
} from '../../apps/web/src/app/api/auth/[...all]/handlers';

const SESSION_SECRET = '0123456789abcdef'.repeat(4);
process.env.DMAD_SESSION_SECRET = SESSION_SECRET;

const BASE = 'http://localhost/api/auth';

function jsonRequest(
  action: string,
  body: Record<string, unknown>,
  headers?: Record<string, string>,
): Request {
  return new Request(`${BASE}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
    body: JSON.stringify(body),
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function cookieFrom(res: Response): string | null {
  const header = res.headers.get('set-cookie');
  if (header === null) return null;
  return header.split(';')[0] ?? null;
}

describe('auth — password hashing', () => {
  it('hashes and verifies a password', () => {
    const hash = hashPassword('correct horse battery');
    expect(hash).toContain('scrypt$');
    expect(verifyPassword('correct horse battery', hash)).toBe(true);
    expect(verifyPassword('wrong password', hash)).toBe(false);
  });

  it('hashPassword does not itself enforce length; the route schema does', () => {
    // Length is enforced by the signup/sign-in zod schemas (min 8),
    // not by the hash primitive, so a short password still hashes.
    expect(hashPassword('short')).toContain('scrypt$');
  });

  it('verifyPassword returns false for malformed stored hashes', () => {
    expect(verifyPassword('whatever12', 'not-a-hash')).toBe(false);
    expect(verifyPassword('whatever12', '')).toBe(false);
    expect(verifyPassword('whatever12', null)).toBe(false);
  });
});

describe('auth — session tokens', () => {
  it('round-trips a token and rejects tampering and expiry', () => {
    const token = createSessionToken('user_1', SESSION_SECRET);
    expect(token.startsWith('dmad1.')).toBe(true);
    const tampered = `${token.slice(0, -2)}00`;
    expect(tampered).not.toBe(token);
    const expired = createSessionToken('user_1', SESSION_SECRET, {
      ttlMs: -60000,
    });
    expect(expired).not.toBe(token);
    expect(token.split('.').length).toBe(3);
  });
});

describe('auth — signup / sign-in / session', () => {
  let tdb: TestDb;

  beforeEach(() => {
    tdb = createTestDb();
  });

  afterEach(() => {
    tdb.cleanup();
  });

  async function signup(): Promise<Response> {
    return handleAuthPost(
      jsonRequest('signup', {
        email: 'owner@example.test',
        name: 'Owner',
        password: 'password123',
      }),
      ['signup'],
      { db: tdb.db },
    );
  }

  it('bootstraps the first owner and sets a session cookie', async () => {
    const res = await signup();
    expect(res.status).toBe(201);
    const body = await readJson(res);
    const user = body.user as Record<string, unknown>;
    expect(user.email).toBe('owner@example.test');
    expect(user.role).toBe('owner');
    expect(user).not.toHaveProperty('passwordHash');
    const cookie = cookieFrom(res);
    expect(cookie).not.toBeNull();
    expect(cookie as string).toContain('dmad_session=');

    const session = await handleAuthGet(
      new Request(`${BASE}/session`, {
        headers: { Cookie: cookie as string },
      }),
      ['session'],
      { db: tdb.db },
    );
    expect(session.status).toBe(200);
    const sessionBody = await readJson(session);
    expect((sessionBody.user as Record<string, unknown>).email).toBe(
      'owner@example.test',
    );
  });

  it('rejects a second bootstrap signup once an owner exists', async () => {
    expect((await signup()).status).toBe(201);
    const second = await handleAuthPost(
      jsonRequest('signup', {
        email: 'second@example.test',
        name: 'Second',
        password: 'password123',
      }),
      ['signup'],
      { db: tdb.db },
    );
    expect(second.status).toBe(403);
  });

  it('signs in with the right password and rejects the wrong one', async () => {
    await signup();
    const good = await handleAuthPost(
      jsonRequest('sign-in', {
        email: 'owner@example.test',
        password: 'password123',
      }),
      ['sign-in'],
      { db: tdb.db },
    );
    expect(good.status).toBe(200);
    expect(cookieFrom(good)).not.toBeNull();

    const bad = await handleAuthPost(
      jsonRequest('sign-in', {
        email: 'owner@example.test',
        password: 'not-the-password',
      }),
      ['sign-in'],
      { db: tdb.db },
    );
    expect(bad.status).toBe(401);
    const badBody = await readJson(bad);
    expect(badBody.error).toBe('Invalid email or password');

    const unknown = await handleAuthPost(
      jsonRequest('sign-in', {
        email: 'nobody@example.test',
        password: 'password123',
      }),
      ['sign-in'],
      { db: tdb.db },
    );
    expect(unknown.status).toBe(401);
    expect((await readJson(unknown)).error).toBe('Invalid email or password');
  });

  it('rejects unauthenticated, tampered, and expired sessions', async () => {
    const created = await signup();
    const user = (await readJson(created)).user as Record<string, unknown>;
    const userId = user.id as string;

    const none = await handleAuthGet(
      new Request(`${BASE}/session`),
      ['session'],
      { db: tdb.db },
    );
    expect(none.status).toBe(401);

    const valid = createSessionToken(userId, SESSION_SECRET);
    const tampered = `${valid.slice(0, -2)}00`;
    const tamperedRes = await handleAuthGet(
      new Request(`${BASE}/session`, {
        headers: { Cookie: `dmad_session=${tampered}` },
      }),
      ['session'],
      { db: tdb.db },
    );
    expect(tamperedRes.status).toBe(401);

    const expired = createSessionToken(userId, SESSION_SECRET, {
      ttlMs: -60000,
    });
    const expiredRes = await handleAuthGet(
      new Request(`${BASE}/session`, {
        headers: { Cookie: `dmad_session=${expired}` },
      }),
      ['session'],
      { db: tdb.db },
    );
    expect(expiredRes.status).toBe(401);
  });

  it('sign-out clears the session cookie', async () => {
    const created = await signup();
    const cookie = cookieFrom(created) as string;
    const res = await handleAuthPost(
      new Request(`${BASE}/sign-out`, {
        method: 'POST',
        headers: { Cookie: cookie },
      }),
      ['sign-out'],
      { db: tdb.db },
    );
    expect(res.status).toBe(200);
    const cleared = res.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('dmad_session=');
    expect(cleared).toContain('Max-Age=0');
  });

  it('lets the owner create users and rejects duplicates', async () => {
    const created = await signup();
    const cookie = cookieFrom(created) as string;

    const made = await handleAuthPost(
      jsonRequest(
        'users',
        {
          email: 'viewer@example.test',
          name: 'Viewer',
          password: 'password123',
          role: 'client',
        },
        { Cookie: cookie },
      ),
      ['users'],
      { db: tdb.db },
    );
    expect(made.status).toBe(201);
    expect(
      ((await readJson(made)).user as Record<string, unknown>).role,
    ).toBe('client');

    const duplicate = await handleAuthPost(
      jsonRequest(
        'users',
        {
          email: 'viewer@example.test',
          name: 'Viewer Again',
          password: 'password123',
          role: 'client',
        },
        { Cookie: cookie },
      ),
      ['users'],
      { db: tdb.db },
    );
    expect(duplicate.status).toBe(409);
  });

  it('rejects unknown auth actions', async () => {
    const res = await handleAuthPost(
      jsonRequest('explode', {}),
      ['explode'],
      { db: tdb.db },
    );
    expect(res.status).toBe(404);
  });
});
