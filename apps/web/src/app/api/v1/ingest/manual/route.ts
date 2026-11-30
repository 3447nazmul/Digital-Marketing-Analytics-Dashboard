/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleIngestManual } from './handlers';

export async function POST(req: Request): Promise<Response> {
  return handleIngestManual(req);
}

