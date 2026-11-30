/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleGetChannel } from './handlers';

type Ctx = { params: Promise<{ channel: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handleGetChannel(req, await ctx.params);
}

