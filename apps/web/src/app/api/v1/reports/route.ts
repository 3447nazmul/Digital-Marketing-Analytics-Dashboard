/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import { handleListReports, handleCreateReport } from './handlers';

export async function GET(req: Request): Promise<Response> {
  return handleListReports(req);
}


export async function POST(req: Request): Promise<Response> {
  return handleCreateReport(req);
}

