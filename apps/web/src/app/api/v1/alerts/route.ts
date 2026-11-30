/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListAlerts, handlePatchAlert } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListAlerts(req);
}


export async function PATCH(req: Request): Promise<Response> {
  return handlePatchAlert(req);
}

