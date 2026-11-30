/**
 * list_campaigns — per-campaign performance for a workspace and date range
 * (plan section 5.1).
 *
 * There is no frozen list-campaigns helper in core, so this tool aggregates
 * directly from `campaigns` + `daily_metrics` with raw SQL through
 * `db.$client` (the same pattern P3/P4 use — importing drizzle-orm
 * helpers here would trip pnpm's strict isolation). Every row is scoped
 * by workspace_id AND is_demo (R6).
 *
 * Conversions are the channel's own conversion metric only (R7): Google
 * Ads `google_ads_conversions`, Meta `meta_results`, GA4 `ga4_key_events`,
 * Email `email_conversions`. Channels with no conversion metric report
 * conversions 0 — the frozen output schema requires a number, and 0 with
 * this documented meaning is honest: no conversion metric exists for the
 * channel. CPL and ROAS are null when their denominator is zero or the
 * revenue rows are absent (R11). Only campaigns with at least one metric
 * row in range are listed; a campaign with no data in range has no
 * performance to report, so it is omitted rather than zero-filled.
 */
import {
  campaignsQuerySchema,
  channelSchema,
  requireWorkspaceScope,
  type CampaignsQuery,
  type CampaignsResponse,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

const DEFAULT_LIMIT = 50;

/** Split a GROUP_CONCAT(char(31)) value back into distinct labels. */
function splitLabels(value: string | null): string[] {
  if (value === null || value === '') {
    return [];
  }
  return [...new Set(value.split('\u001f').filter((part) => part !== ''))];
}

interface CampaignAggregateRow {
  id: string;
  name: string | null;
  channel: string | null;
  status: string | null;
  spend: number;
  leads: number;
  conversions: number;
  revenue: number;
  revenue_rows: number;
  row_count: number;
  source_labels: string | null;
}

export async function executeListCampaigns(
  ctx: McpContext,
  input: CampaignsQuery,
): Promise<CampaignsResponse & { date_range: { start_date: string; end_date: string } }> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);
  const limit = input.limit ?? DEFAULT_LIMIT;

  const params: unknown[] = [
    scope.workspaceId,
    scope.isDemo,
    input.start_date,
    input.end_date,
  ];
  let channelFilter = '';
  if (input.channel !== undefined) {
    channelFilter = ' AND c.channel = ?';
    params.push(input.channel);
  }
  const rows = ctx.db.$client
    .prepare(
      'SELECT c.id AS id, c.name AS name, c.channel AS channel, ' +
        'c.status AS status, ' +
        "SUM(CASE WHEN dm.metric_name = 'spend_cents' THEN dm.metric_value ELSE 0 END) AS spend, " +
        "SUM(CASE WHEN dm.metric_name = 'leads' THEN dm.metric_value ELSE 0 END) AS leads, " +
        'SUM(CASE WHEN ' +
        "(dm.channel = 'google_ads' AND dm.metric_name = 'google_ads_conversions') OR " +
        "(dm.channel = 'meta_ads' AND dm.metric_name = 'meta_results') OR " +
        "(dm.channel = 'ga4' AND dm.metric_name = 'ga4_key_events') OR " +
        "(dm.channel = 'email' AND dm.metric_name = 'email_conversions') " +
        'THEN dm.metric_value ELSE 0 END) AS conversions, ' +
        "SUM(CASE WHEN dm.metric_name = 'revenue_cents' THEN dm.metric_value ELSE 0 END) AS revenue, " +
        "SUM(CASE WHEN dm.metric_name = 'revenue_cents' THEN 1 ELSE 0 END) AS revenue_rows, " +
        'COUNT(*) AS row_count, ' +
        'GROUP_CONCAT(COALESCE(ds.label, ds.id), char(31)) AS source_labels ' +
        'FROM campaigns c ' +
        'JOIN daily_metrics dm ON dm.campaign_id = c.id ' +
        'AND dm.workspace_id = c.workspace_id AND dm.is_demo = c.is_demo ' +
        'JOIN data_sources ds ON ds.id = dm.source_id ' +
        'WHERE c.workspace_id = ? AND c.is_demo = ? ' +
        'AND dm.metric_date >= ? AND dm.metric_date <= ?' +
        channelFilter +
        ' GROUP BY c.id',
    )
    .all(...params) as CampaignAggregateRow[];

  const items = rows.flatMap((row) => {
    const channel = channelSchema.safeParse(row.channel);
    if (!channel.success || row.row_count === 0) {
      // Campaigns with no parseable channel cannot be represented in the
      // frozen output contract, so they are excluded (documented).
      return [];
    }
    const spendCents = Math.round(row.spend);
    const leads = Math.round(row.leads);
    const conversions = Math.round(row.conversions);
    const revenueCents = Math.round(row.revenue);
    return [
      {
        id: row.id,
        name: row.name ?? '',
        channel: channel.data,
        status: row.status ?? 'unknown',
        spend_cents: spendCents,
        leads,
        conversions,
        cpl_cents: leads > 0 ? spendCents / leads : null,
        roas:
          spendCents > 0 && row.revenue_rows > 0
            ? revenueCents / spendCents
            : null,
        sources: splitLabels(row.source_labels),
      },
    ];
  });

  const sortBy = input.sort_by ?? 'spend';
  const nullsLast = (a: number | null, b: number | null): number => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return 0;
  };
  items.sort((a, b) => {
    let order = 0;
    if (sortBy === 'spend') order = b.spend_cents - a.spend_cents;
    else if (sortBy === 'conversions') order = b.conversions - a.conversions;
    else if (sortBy === 'cpl') {
      order = nullsLast(a.cpl_cents, b.cpl_cents);
      if (order === 0 && a.cpl_cents !== null && b.cpl_cents !== null) {
        order = a.cpl_cents - b.cpl_cents;
      }
    } else if (sortBy === 'roas') {
      order = nullsLast(b.roas, a.roas);
      if (order === 0 && a.roas !== null && b.roas !== null) {
        order = b.roas - a.roas;
      }
    }
    if (order !== 0) return order;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  return {
    workspace_id: input.workspace_id,
    data_mode: scope.dataMode,
    date_range: { start_date: input.start_date, end_date: input.end_date },
    campaigns: items.slice(0, limit),
  };
}

export const listCampaignsTool: ToolDefinition<
  CampaignsQuery,
  CampaignsResponse & { date_range: { start_date: string; end_date: string } }
> = {
  name: 'list_campaigns',
  requiredScope: 'campaigns:read',
  description:
    'Campaign performance (spend, leads, conversions, CPL, ROAS, sources) for a workspace and date range, sorted by spend, conversions, CPL, or ROAS. Campaigns with no data in range are omitted.',
  parser: campaignsQuerySchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      channel: {
        type: 'string',
        enum: [
          'ga4',
          'google_ads',
          'meta_ads',
          'social',
          'email',
          'seo',
          'crm_revenue',
        ],
      },
      sort_by: { type: 'string', enum: ['spend', 'conversions', 'cpl', 'roas'] },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    required: ['workspace_id', 'start_date', 'end_date'],
    additionalProperties: false,
  },
  execute: executeListCampaigns,
};
