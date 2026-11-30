/**
 * get_recommendations — AI-drafted recommendations awaiting owner decision
 * (plan section 5.1).
 *
 * Read-only: this tool never drafts, approves, or executes anything
 * (R14–R16, R18). Every entry carries `requires_owner_approval: true`
 * because approval is the only path from draft to approved, and approval
 * itself executes nothing — the owner applies the change manually.
 * Entries are the frozen `Recommendation` shape (evidence included, so
 * an agent can inspect what grounded the draft). Newest first, capped
 * at 100. Like alerts, recommendations belong to exactly one workspace,
 * so the workspace_id filter alone enforces R6.
 *
 * Input has no frozen schema: the workspace id is parsed with the frozen
 * `idSchema` and `status` is checked against the frozen status enum by
 * hand (all four values are accepted, not just the three the plan
 * lists — `executed_manually` is a real stored state).
 */
import {
  idSchema,
  recommendationSchema,
  recommendationStatusSchema,
  requireWorkspaceScope,
  type DataMode,
  type Recommendation,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export interface GetRecommendationsInput {
  workspace_id: string;
  status?: Recommendation['status'];
}

export interface RecommendationEntry extends Recommendation {
  requires_owner_approval: true;
}

export interface GetRecommendationsOutput {
  workspace_id: string;
  data_mode: DataMode;
  recommendations: RecommendationEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseGetRecommendationsInput(
  input: unknown,
): GetRecommendationsInput {
  if (!isRecord(input)) {
    throw new Error('get_recommendations input must be an object');
  }
  const workspaceId = idSchema.parse(input.workspace_id);
  let status: GetRecommendationsInput['status'];
  if (input.status !== undefined) {
    const parsed = recommendationStatusSchema.safeParse(input.status);
    if (!parsed.success) {
      throw new Error(
        'status must be one of: draft, approved, rejected, executed_manually',
      );
    }
    status = parsed.data;
  }
  return { workspace_id: workspaceId, status };
}

interface RecommendationRow {
  id: string;
  workspace_id: string;
  title: string | null;
  rationale: string | null;
  action_type: string;
  expected_impact_score: number | null;
  evidence_json: string | null;
  status: string;
  decided_by: string | null;
  decided_at: string | null;
}

export async function executeGetRecommendations(
  ctx: McpContext,
  input: GetRecommendationsInput,
): Promise<GetRecommendationsOutput> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);
  const params: unknown[] = [input.workspace_id];
  let statusFilter = '';
  if (input.status !== undefined) {
    statusFilter = ' AND status = ?';
    params.push(input.status);
  }
  const rows = ctx.db.$client
    .prepare(
      'SELECT id, workspace_id, title, rationale, action_type, ' +
        'expected_impact_score, evidence_json, status, decided_by, ' +
        'decided_at FROM recommendations WHERE workspace_id = ?' +
        statusFilter +
        ' ORDER BY created_at DESC, rowid DESC LIMIT 100',
    )
    .all(...params) as RecommendationRow[];
  const recommendations = rows.map((row) => {
    const recommendation = recommendationSchema.parse({
      id: row.id,
      workspace_id: row.workspace_id,
      title: row.title ?? '',
      rationale: row.rationale ?? '',
      action_type: row.action_type,
      expected_impact_score: row.expected_impact_score ?? 0,
      evidence_json: row.evidence_json ?? '{}',
      status: row.status,
      decided_by: row.decided_by,
      decided_at: row.decided_at,
    });
    return { ...recommendation, requires_owner_approval: true as const };
  });
  return {
    workspace_id: input.workspace_id,
    data_mode: scope.dataMode,
    recommendations,
  };
}

export const getRecommendationsTool: ToolDefinition<
  GetRecommendationsInput,
  GetRecommendationsOutput
> = {
  name: 'get_recommendations',
  requiredScope: 'recommendations:read',
  description:
    'Drafted recommendations awaiting explicit owner approval. Read-only: never drafts, approves, or executes. Every entry requires owner approval.',
  parser: { parse: parseGetRecommendationsInput },
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      status: {
        type: 'string',
        enum: ['draft', 'approved', 'rejected', 'executed_manually'],
      },
    },
    required: ['workspace_id'],
    additionalProperties: false,
  },
  execute: executeGetRecommendations,
};
