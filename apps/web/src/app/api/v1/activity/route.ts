/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleGetActivity } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleGetActivity(req);
}

