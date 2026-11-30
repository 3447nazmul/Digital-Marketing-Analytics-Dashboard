/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListWebhooks, handleCreateWebhook } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListWebhooks(req);
}


export async function POST(req: Request): Promise<Response> {
  return handleCreateWebhook(req);
}

