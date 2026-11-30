/**
 * anomaly_report — deterministic anomaly findings for a workspace
 * (plan section 5.1).
 *
 * Delegates to P4's `detectAnomalies` (read-only, robust Z-score over a
 * rolling baseline). The output is the frozen `AnomalyReport` shape:
 * workspace_id, data_mode, anomalies — each finding carrying its
 * baseline median, Z-score, date, and plain-language explanation (R10).
 * An optional severity filter narrows the findings; the detector itself
 * only ever emits `warning`/`critical`, so `info` honestly yields none.
 *
 * Input has no frozen schema, so this file validates by hand: the
 * workspace id is parsed with the frozen `idSchema`, `lookback_days`
 * must be an integer in 1–365, and `severity` must be a known value.
 * Every rejection is a plain Error the registry turns into a tool error.
 */
import {
  detectAnomalies,
  idSchema,
  type AnomalyReport,
} from '@dmad/core';
import type { McpContext, ToolDefinition } from './types';

export interface AnomalyReportInput {
  workspace_id: string;
  lookback_days?: number;
  severity?: 'info' | 'warning' | 'critical';
}

const SEVERITIES = ['info', 'warning', 'critical'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAnomalyReportInput(input: unknown): AnomalyReportInput {
  if (!isRecord(input)) {
    throw new Error('anomaly_report input must be an object');
  }
  const workspaceId = idSchema.parse(input.workspace_id);
  let lookbackDays: number | undefined;
  if (input.lookback_days !== undefined) {
    if (
      typeof input.lookback_days !== 'number' ||
      !Number.isInteger(input.lookback_days) ||
      input.lookback_days < 1 ||
      input.lookback_days > 365
    ) {
      throw new Error('lookback_days must be an integer between 1 and 365');
    }
    lookbackDays = input.lookback_days;
  }
  let severity: AnomalyReportInput['severity'];
  if (input.severity !== undefined) {
    if (
      typeof input.severity !== 'string' ||
      !(SEVERITIES as readonly string[]).includes(input.severity)
    ) {
      throw new Error('severity must be one of: info, warning, critical');
    }
    severity = input.severity as AnomalyReportInput['severity'];
  }
  return { workspace_id: workspaceId, lookback_days: lookbackDays, severity };
}

export async function executeAnomalyReport(
  ctx: McpContext,
  input: AnomalyReportInput,
): Promise<AnomalyReport> {
  const report = detectAnomalies(ctx.db, input.workspace_id, {
    lookbackDays: input.lookback_days,
  });
  if (input.severity === undefined) {
    return report;
  }
  return {
    ...report,
    anomalies: report.anomalies.filter(
      (anomaly) => anomaly.severity === input.severity,
    ),
  };
}

export const anomalyReportTool: ToolDefinition<
  AnomalyReportInput,
  AnomalyReport
> = {
  name: 'anomaly_report',
  requiredScope: 'anomalies:read',
  description:
    'Deterministic statistical anomalies (robust Z-score, 28-day default baseline) for a workspace. Read-only; an empty list means nothing crossed the threshold.',
  parser: { parse: parseAnomalyReportInput },
  inputJsonSchema: {
    type: 'object',
    properties: {
      workspace_id: { type: 'string', minLength: 1 },
      lookback_days: { type: 'integer', minimum: 1, maximum: 365, default: 28 },
      severity: { type: 'string', enum: ['info', 'warning', 'critical'] },
    },
    required: ['workspace_id'],
    additionalProperties: false,
  },
  execute: executeAnomalyReport,
};
