/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListApiKeys, handleCreateApiKey } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListApiKeys(req);
}


export async function POST(req: Request): Promise<Response> {
  return handleCreateApiKey(req);
}

