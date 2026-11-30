/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListGoals, handleCreateGoal, handlePatchGoal } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListGoals(req);
}


export async function POST(req: Request): Promise<Response> {
  return handleCreateGoal(req);
}


export async function PATCH(req: Request): Promise<Response> {
  return handlePatchGoal(req);
}

