/**
 * list_alerts — stored goal-breach and anomaly alerts for a workspace
 * (plan section 5.1).
 *
 * Reads the `alerts` table with raw SQL through `db.$client` (importing
 * drizzle-orm helpers here would trip pnpm's strict isolation — the same
 * reason P3/P4 use raw SQL at this boundary). Rows are validated with
 * the frozen `alertSchema`, then narrowed to the plan's output shape
 * plus the alert's channel and evaluated date range. Newest first,
 * capped at 100. Alerts carry no is_demo column: they belong to exactly
 * one workspace, so the workspace_id filter alone enforces R6.
 */
import {
  alertSchema,
  alertsQuerySchema,
  requireWorkspaceScope,
  type Alert,
  type AlertsQuery,
  type DataMode,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export interface AlertListEntry {
  id: string;
  type: Alert['type'];
  severity: Alert['severity'];
  channel: Alert['channel'];
  kpi_key: string;
  title: string;
  observed_value: number | null;
  expected_value: number | null;
  date_range_start: string;
  date_range_end: string;
  status: Alert['status'];
  created_at: string;
}

export interface ListAlertsOutput {
  workspace_id: string;
  data_mode: DataMode;
  alerts: AlertListEntry[];
}

interface AlertRow {
  id: string;
  workspace_id: string;
  type: string;
  severity: string;
  channel: string | null;
  kpi_key: string;
  title: string;
  explanation: string;
  observed_value: number | null;
  expected_value: number | null;
  date_range_start: string;
  date_range_end: string;
  status: string;
  created_at: string;
}

export async function executeListAlerts(
  ctx: McpContext,
  input: AlertsQuery,
): Promise<ListAlertsOutput> {
  const scope = requireWorkspaceScope(ctx.db, input.workspace_id);
  const params: unknown[] = [input.workspace_id];
  let statusFilter = '';
  if (input.status !== undefined) {
    statusFilter = ' AND status = ?';
    params.push(input.status);
  }
  const rows = ctx.db.$client
    .prepare(
      'SELECT id, workspace_id, type, severity, channel, kpi_key, title, ' +
        'explanation, observed_value, expected_value, date_range_start, ' +
        'date_range_end, status, created_at FROM alerts ' +
        'WHERE workspace_id = ?' +
        statusFilter +
        ' ORDER BY created_at DESC, rowid DESC LIMIT 100',
    )
    .all(...params) as AlertRow[];
  const alerts = rows.map((row) => {
    const alert = alertSchema.parse({
      id: row.id,
      workspace_id: row.workspace_id,
      type: row.type,
      severity: row.severity,
      channel: row.channel,
      kpi_key: row.kpi_key,
      title: row.title,
      explanation: row.explanation,
      observed_value: row.observed_value,
      expected_value: row.expected_value,
      date_range_start: row.date_range_start,
      date_range_end: row.date_range_end,
      status: row.status,
      created_at: row.created_at,
    });
    return {
      id: alert.id,
      type: alert.type,
      severity: alert.severity,
      channel: alert.channel,
      kpi_key: alert.kpi_key,
      title: alert.title,
      observed_value: alert.observed_value,
      expected_value: alert.expected_value,
      date_range_start: alert.date_range_start,
      date_range_end: alert.date_range_end,
      status: alert.status,
      created_at: alert.created_at,
    };
  });
  return { workspace_id: input.workspace_id, data_mode: scope.dataMode, alerts };
}

export const listAlertsTool: ToolDefinition<AlertsQuery, ListAlertsOutput> = {
  name: 'list_alerts',
  requiredScope: 'alerts:read',
  description:
    'Stored goal-breach and anomaly alerts for a workspace, newest first (max 100), optionally filtered by status.',
  parser: alertsQuerySchema,
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      status: { type: 'string', enum: ['open', 'acknowledged', 'resolved'] },
    },
    required: ['workspace_id'],
    additionalProperties: false,
  },
  execute: executeListAlerts,
};
