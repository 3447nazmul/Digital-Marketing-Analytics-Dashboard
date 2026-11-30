/** Thin Next.js route adapters. Handlers live in ./handlers.ts
 * (route modules may only export HTTP method handlers). */
import {
  errorToResponse,
  parseJsonBody,
  validateQuery,
} from '../../../../../lib/http';
import { handleAiSummary, summaryBodySchema } from './handlers';

export async function POST(req: Request): Promise<Response> {
  try {
    const body = summaryBodySchema.parse(await parseJsonBody(req));
    return await handleAiSummary(req, body);
  } catch (error) {
    return errorToResponse(error);
  }
}


export async function GET(req: Request): Promise<Response> {
  try {
    const query = validateQuery(summaryBodySchema, req);
    return await handleAiSummary(req, query);
  } catch (error) {
    return errorToResponse(error);
  }
}

