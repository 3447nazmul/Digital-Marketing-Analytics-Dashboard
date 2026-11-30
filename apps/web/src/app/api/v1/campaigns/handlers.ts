/**
 * GET /api/v1/campaigns — campaign performance roll-up (frozen
 * campaignsQuerySchema / campaignsResponseSchema).
 *
 * Aggregation definitions (no core helper exists; the query below is
 * the single definition, documented in docs/api.md):
 * - spend_cents: SUM of `spend_cents` rows for the campaign.
 * - leads: SUM of `leads` rows.
 * - conversions: SUM of the channel conversion metrics
 *   (google_ads_conversions, meta_results, ga4_key_events,
 *   email_conversions) — platform metrics keep distinct names (R7)
 *   and are summed only within their own campaign.
 * - cpl_cents: spend / leads, null when either side has no rows or
 *   leads is 0 (R11). roas: revenue / spend, null when either side
 *   has no rows or spend is 0.
 * - sources: distinct data-source labels behind the campaign's rows.
 * Only campaigns with at least one metric row in range appear.
 * All rows are scoped by workspace_id AND is_demo (R6).
 */
import {
  campaignsResponseSchema,
  campaignsQuerySchema,
  requireWorkspaceScope,
} from '@dmad/core';
import {
  requireAuth,
  requireWorkspaceAccess,
} from '../../../../lib/auth';
import {
  errorToResponse,
  jsonResponse,
  resolveDb,
  validateQuery,
  type RouteDeps,
} from '../../../../lib/http';

const CONVERSION_METRICS = [
  'google_ads_conversions',
  'meta_results',
  'ga4_key_events',
  'email_conversions',
];

interface CampaignAggregateRow {
  id: string;
  name: string | null;
  channel: string | null;
  status: string | null;
  spend_cents: number;
  spend_rows: number;
  leads: number;
  leads_rows: number;
  conversions: number;
  revenue_cents: number;
  revenue_rows: number;
  sources: string | null;
}

export async function handleListCampaigns(
  req: Request,
  deps?: RouteDeps,
): Promise<Response> {
  try {
    const db = resolveDb(deps);
    const auth = requireAuth(db, req);
    const query = validateQuery(campaignsQuerySchema, req);
    requireWorkspaceAccess(
      db,
      auth,
      query.workspace_id,
      'read',
      'campaigns:read',
    );
    const scope = requireWorkspaceScope(db, query.workspace_id);
    const limit = query.limit ?? 50;
    const placeholders = CONVERSION_METRICS.map(() => '?').join(', ');
    const rows = db.$client
      .prepare(
        'SELECT c.id AS id, c.name AS name, c.channel AS channel, ' +
          'c.status AS status, ' +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'spend_cents' THEN dm.metric_value ELSE 0 END), 0) AS spend_cents, " +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'spend_cents' THEN 1 ELSE 0 END), 0) AS spend_rows, " +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'leads' THEN dm.metric_value ELSE 0 END), 0) AS leads, " +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'leads' THEN 1 ELSE 0 END), 0) AS leads_rows, " +
          `COALESCE(SUM(CASE WHEN dm.metric_name IN (${placeholders}) THEN dm.metric_value ELSE 0 END), 0) AS conversions, ` +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'revenue_cents' THEN dm.metric_value ELSE 0 END), 0) AS revenue_cents, " +
          "COALESCE(SUM(CASE WHEN dm.metric_name = 'revenue_cents' THEN 1 ELSE 0 END), 0) AS revenue_rows, " +
          'GROUP_CONCAT(DISTINCT ds.label) AS sources ' +
          'FROM campaigns c ' +
          'JOIN daily_metrics dm ON dm.campaign_id = c.id ' +
          'JOIN data_sources ds ON ds.id = dm.source_id ' +
          'WHERE c.workspace_id = ? AND c.is_demo = ? ' +
          'AND dm.workspace_id = ? AND dm.is_demo = ? ' +
          'AND dm.metric_date >= ? AND dm.metric_date <= ? ' +
          (query.channel !== undefined ? 'AND c.channel = ? ' : '') +
          'GROUP BY c.id, c.name, c.channel, c.status',
      )
      .all(
        ...CONVERSION_METRICS,
        query.workspace_id,
        scope.isDemo,
        query.workspace_id,
        scope.isDemo,
        query.start_date,
        query.end_date,
        ...(query.channel !== undefined ? [query.channel] : []),
      ) as CampaignAggregateRow[];

    const campaigns = rows.map((row) => {
      const spend = Math.round(row.spend_cents);
      const leads = Math.round(row.leads);
      const cpl =
        row.spend_rows > 0 && row.leads_rows > 0 && leads > 0
          ? spend / leads
          : null;
      const roas =
        row.revenue_rows > 0 && row.spend_rows > 0 && spend > 0
          ? Math.round(row.revenue_cents) / spend
          : null;
      return {
        id: row.id,
        name: row.name ?? 'Unnamed campaign',
        channel: row.channel ?? 'crm_revenue',
        status: row.status ?? 'unknown',
        spend_cents: spend,
        leads,
        conversions: Math.round(row.conversions),
        cpl_cents: cpl,
        roas,
        sources:
          row.sources === null
            ? []
            : row.sources.split(',').filter((label) => label !== ''),
      };
    });

    const sortBy = query.sort_by ?? 'spend';
    const nullsLast = (a: number | null, b: number | null): number => {
      if (a === null && b === null) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return 0;
    };
    campaigns.sort((a, b) => {
      if (sortBy === 'spend') return b.spend_cents - a.spend_cents;
      if (sortBy === 'conversions') return b.conversions - a.conversions;
      if (sortBy === 'cpl') {
        const order = nullsLast(a.cpl_cents, b.cpl_cents);
        return order !== 0
          ? order
          : (a.cpl_cents ?? 0) - (b.cpl_cents ?? 0);
      }
      const order = nullsLast(b.roas, a.roas);
      return order !== 0 ? order : (b.roas ?? 0) - (a.roas ?? 0);
    });

    return jsonResponse(
      campaignsResponseSchema.parse({
        workspace_id: query.workspace_id,
        data_mode: scope.dataMode,
        campaigns: campaigns.slice(0, limit),
      }),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

