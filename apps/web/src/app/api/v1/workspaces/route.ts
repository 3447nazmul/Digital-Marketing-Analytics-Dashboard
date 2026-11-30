/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListWorkspaces, handleCreateWorkspace } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListWorkspaces(req);
}


export async function POST(req: Request): Promise<Response> {
  return handleCreateWorkspace(req);
}

