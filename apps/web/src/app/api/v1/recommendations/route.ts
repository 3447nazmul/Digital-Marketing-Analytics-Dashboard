/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListRecommendations } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListRecommendations(req);
}

