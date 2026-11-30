/**
 * Edge middleware: presence-only credential check for /api/v1/*.
 *
 * The Edge runtime cannot open the SQLite database, so this middleware
 * deliberately does NOT verify credentials — it only rejects requests
 * that carry neither an Authorization header nor a session cookie
 * with a 401. Validity (signature, expiry, workspace scope) is
 * enforced inside every route handler via lib/auth.ts, which runs on
 * the Node.js runtime with database access.
 */
import { NextRequest, NextResponse } from 'next/server';

/**
 * Must match SESSION_COOKIE_NAME in lib/auth.ts. Duplicated here
 * because middleware runs on the Edge runtime and must not import
 * lib/auth.ts (which pulls in better-sqlite3 via @dmad/core).
 */
const SESSION_COOKIE_NAME = 'dmad_session';

export function middleware(request: NextRequest): NextResponse {
  const hasAuthorization = request.headers.get('authorization') !== null;
  const hasSessionCookie =
    request.cookies.get(SESSION_COOKIE_NAME) !== undefined;
  if (!hasAuthorization && !hasSessionCookie) {
    return NextResponse.json(
      { error: 'Authentication required', code: 'unauthorized' },
      { status: 401 },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/api/v1/:path*'],
};
