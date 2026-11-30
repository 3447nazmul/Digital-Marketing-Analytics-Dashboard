/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleAddMember } from './handlers';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handleAddMember(req, await ctx.params);
}

