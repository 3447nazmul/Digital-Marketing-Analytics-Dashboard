/**
 * ask_analytics — plain-language Q&A grounded strictly in workspace data
 * (plan section 5.1).
 *
 * Delegates to P5's `answerQuestion`: the question is turned into a
 * bounded, read-only query plan — the model never writes SQL and never
 * sees raw rows. When the workspace lacks the data to answer, the
 * result says so (`unanswerable: true`) and names the missing import
 * instead of guessing (R20). The output adds `workspace_id` and
 * `data_mode` to the frozen `AiAskResponse` shape.
 */
import {
  aiAskRequestSchema,
  answerQuestion,
  requireWorkspaceScope,
  type AiAskRequest,
  type AiAskResponse,
  type DataMode,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export type AskAnalyticsOutput = AiAskResponse & {
  workspace_id: string;
  data_mode: DataMode;
};

export async function executeAskAnalytics(
  ctx: McpContext,
  input: AiAskRequest,
): Promise<AskAnalyticsOutput> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);
  const dateRange =
    input.start_date !== undefined && input.end_date !== undefined
      ? { start_date: input.start_date, end_date: input.end_date }
      : undefined;
  const response = await answerQuestion(
    ctx.db,
    input.workspace_id,
    input.question,
    dateRange,
    { gemini: ctx.gemini, actorId: ctx.actorId },
  );
  return {
    workspace_id: input.workspace_id,
    data_mode: scope.dataMode,
    ...response,
  };
}

export const askAnalyticsTool: ToolDefinition<AiAskRequest, AskAnalyticsOutput> = {
  name: 'ask_analytics',
  requiredScope: 'ai:read',
  description:
    'Answer a plain-language marketing question from the workspace’s own numbers only. Returns unanswerable: true with the missing data named when the workspace cannot answer.',
  parser: aiAskRequestSchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      question: { type: 'string', minLength: 1 },
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    },
    required: ['workspace_id', 'question'],
    additionalProperties: false,
  },
  execute: executeAskAnalytics,
};
