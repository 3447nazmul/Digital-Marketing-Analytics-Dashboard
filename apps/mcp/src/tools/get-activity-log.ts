/**
 * get_activity_log — the append-only autonomous activity ledger for a
 * workspace (plan section 5.1, rule R17).
 *
 * Delegates to P1's `getActivityLog` (newest first, limit clamped to
 * 1–100) and narrows each entry to the frozen `activityEntrySchema`
 * shape. The output adds `workspace_id` and `data_mode` to the frozen
 * `ActivityResponse` shape. Read-only; the registry logs each MCP call
 * itself after the handler returns, so a call to this tool never shows
 * its own log entry in its own result.
 */
import {
  activityQuerySchema,
  getActivityLog,
  requireWorkspaceScope,
  type ActivityQuery,
  type ActivityResponse,
  type DataMode,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export type GetActivityLogOutput = ActivityResponse & {
  data_mode: DataMode;
};

export async function executeGetActivityLog(
  ctx: McpContext,
  input: ActivityQuery,
): Promise<GetActivityLogOutput> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);
  const entries = getActivityLog(ctx.db, {
    workspaceId: input.workspace_id,
    limit: input.limit,
    actorType: input.actor_type,
  });
  return {
    workspace_id: input.workspace_id,
    data_mode: scope.dataMode,
    entries: entries.map((entry) => ({
      id: entry.id,
      actor_type: entry.actorType,
      actor_id: entry.actorId,
      action: entry.action,
      status: entry.status,
      summary: entry.summary,
      created_at: entry.createdAt,
    })),
  };
}

export const getActivityLogTool: ToolDefinition<
  ActivityQuery,
  GetActivityLogOutput
> = {
  name: 'get_activity_log',
  requiredScope: 'activity:read',
  description:
    'Append-only activity log for a workspace (autonomous jobs, AI calls, alerts, approvals), newest first, max 100 entries.',
  parser: activityQuerySchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      actor_type: {
        type: 'string',
        enum: ['user', 'autonomous_worker', 'mcp_agent', 'api_client'],
      },
    },
    required: ['workspace_id'],
    additionalProperties: false,
  },
  execute: executeGetActivityLog,
};
