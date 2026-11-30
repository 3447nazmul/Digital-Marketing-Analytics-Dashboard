/**
 * get_kpis — Owner Overview KPIs or one channel report (plan section 5.1).
 *
 * Input/output contracts are the frozen P1/P3 schemas: `kpisQuerySchema`
 * for input, `kpiOverviewResponseSchema` (overview) or
 * `channelReportSchema` (one channel) for output. The overview variant
 * gains `channel: "overview"` and an empty `diagnostics` array so both
 * variants share one envelope shape. Every value carries its provenance
 * (source_labels / batch_ids) from the KPI engine (R10); uncomputable
 * values are null, never guessed (R11).
 */
import {
  getChannelReport,
  getOverviewKpis,
  kpisQuerySchema,
  type ChannelReport,
  type DiagnosticValue,
  type KpiOverviewResponse,
  type KpisQuery,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export type GetKpisOutput =
  | (KpiOverviewResponse & {
      channel: 'overview';
      diagnostics: DiagnosticValue[];
    })
  | ChannelReport;

export async function executeGetKpis(
  ctx: McpContext,
  input: KpisQuery,
): Promise<GetKpisOutput> {
  const range = { start_date: input.start_date, end_date: input.end_date };
  if (input.channel === undefined || input.channel === 'overview') {
    const overview = getOverviewKpis(ctx.db, input.workspace_id, range);
    return { ...overview, channel: 'overview' as const, diagnostics: [] };
  }
  return getChannelReport(ctx.db, input.workspace_id, input.channel, range);
}

export const getKpisTool: ToolDefinition<KpisQuery, GetKpisOutput> = {
  name: 'get_kpis',
  requiredScope: 'kpis:read',
  description:
    'Owner Overview KPIs (8 cards) or one channel report for a workspace and date range. Every value carries source labels and import batch IDs; uncomputable values are null.',
  parser: kpisQuerySchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      channel: {
        type: 'string',
        enum: [
          'overview',
          'ga4',
          'google_ads',
          'meta_ads',
          'social',
          'email',
          'seo',
        ],
      },
    },
    required: ['workspace_id', 'start_date', 'end_date'],
    additionalProperties: false,
  },
  execute: executeGetKpis,
};
