/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleAuthPost, handleAuthGet } from './handlers';

type Ctx = { params: Promise<{ all: string[] }> };

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const { all } = await ctx.params;
  return handleAuthPost(req, all);
}


export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { all } = await ctx.params;
  return handleAuthGet(req, all);
}

