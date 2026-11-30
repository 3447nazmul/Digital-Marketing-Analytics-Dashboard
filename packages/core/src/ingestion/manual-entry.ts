/**
 * Manual metric entry (plan sections 4 and 5.2).
 *
 * Hand-entered figures go through the same audit chain as CSV imports:
 * one data source (source_type 'manual'), one import batch (filename
 * null, checksum over the canonical request JSON), and metric rows
 * carrying the workspace's is_demo flag — all in one transaction.
 *
 * Metric classification reuses the CSV catalog (KNOWN_METRICS): a known
 * metric name must use its canonical unit and value rules, and gets its
 * canonical class (kpi_input / diagnostic / signal). An unknown name is
 * accepted as a custom metric with class 'diagnostic' and the unit the
 * caller supplied, validated by the generic rules for that unit.
 */
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import { campaigns } from '../db/schema';
import { logActivity } from '../activity/logger';
import {
  importBatchResultSchema,
  manualEntryRequestSchema,
  type ManualMetric,
} from '../schemas/ingestion';
import type {
  Channel,
  MetricClass,
  MetricUnit,
} from '../schemas/shared';
import {
  checkNumericValue,
  KNOWN_METRICS,
  type ValueKind,
} from './csv-parser';
import {
  ensureDataSource,
  insertMetricRows,
  recordImportBatch,
  runInTransaction,
  sha256Hex,
  type IngestResult,
} from './audit';

/** One or more manual-entry problems; nothing was written. */
export class ManualEntryValidationError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Manual entry rejected: ${problems.join('; ')}`);
    this.name = 'ManualEntryValidationError';
    this.problems = problems;
  }
}

export interface ManualEntryPayload {
  channel: Channel;
  metric_date: string;
  metrics: ManualMetric[];
  campaign_id?: string;
}

interface ResolvedManualMetric {
  metricName: string;
  metricValue: number;
  unit: MetricUnit;
  metricClass: MetricClass;
}

function genericKindForUnit(unit: MetricUnit): ValueKind {
  if (unit === 'count') {
    return 'count';
  }
  if (unit === 'currency_cents') {
    return 'money-minor';
  }
  return 'ratio';
}

function resolveManualMetrics(
  metrics: readonly ManualMetric[],
): { resolved: ResolvedManualMetric[]; problems: string[] } {
  const resolved: ResolvedManualMetric[] = [];
  const problems: string[] = [];
  metrics.forEach((metric, index) => {
    const known = KNOWN_METRICS.get(metric.metric_name);
    if (known !== undefined) {
      if (known.unit !== metric.unit) {
        problems.push(
          `metric[${index}] "${metric.metric_name}": unit must be ${known.unit}, got ${metric.unit}`,
        );
      }
      const violation = checkNumericValue(known.kind, metric.metric_value, known);
      if (violation !== null) {
        problems.push(
          `metric[${index}] "${metric.metric_name}": ${violation} (got ${metric.metric_value})`,
        );
      }
      resolved.push({
        metricName: metric.metric_name,
        metricValue: metric.metric_value,
        unit: metric.unit,
        metricClass: known.metricClass,
      });
      return;
    }
    const violation = checkNumericValue(
      genericKindForUnit(metric.unit),
      metric.metric_value,
      metric.unit === 'ratio' ? { min: 0, max: 1 } : { min: 0 },
    );
    if (violation !== null) {
      problems.push(
        `metric[${index}] "${metric.metric_name}": ${violation} (got ${metric.metric_value})`,
      );
    }
    resolved.push({
      metricName: metric.metric_name,
      metricValue: metric.metric_value,
      unit: metric.unit,
      metricClass: 'diagnostic',
    });
  });
  return { resolved, problems };
}

/**
 * Record hand-entered metrics for one date. The campaign_id, when
 * given, must reference a campaign that already exists in this
 * workspace (manual entry never invents campaigns).
 */
export function ingestManualEntry(
  db: AppDatabase,
  workspaceId: string,
  payload: ManualEntryPayload,
  actorId: string,
): IngestResult {
  const request = manualEntryRequestSchema.parse({
    workspace_id: workspaceId,
    ...payload,
  });
  const scope = requireWorkspaceScope(db, workspaceId);
  const { resolved, problems } = resolveManualMetrics(request.metrics);

  let campaignId: string | null = null;
  if (request.campaign_id !== undefined) {
    const campaign = db
      .select({ id: campaigns.id, workspaceId: campaigns.workspaceId })
      .from(campaigns)
      .where(eq(campaigns.id, request.campaign_id))
      .get();
    if (campaign === undefined) {
      problems.push(`campaign_id "${request.campaign_id}" does not exist`);
    } else if (campaign.workspaceId !== workspaceId) {
      problems.push(
        `campaign_id "${request.campaign_id}" belongs to a different workspace`,
      );
    } else {
      campaignId = campaign.id;
    }
  }
  if (problems.length > 0) {
    throw new ManualEntryValidationError(problems);
  }

  const result = runInTransaction(db, () => {
    const sourceId = ensureDataSource(db, {
      workspaceId,
      channel: request.channel,
      sourceType: 'manual',
      label: 'manual entry',
    });
    const batchId = recordImportBatch(db, {
      workspaceId,
      sourceId,
      filename: null,
      rowCount: resolved.length,
      dateMin: request.metric_date,
      dateMax: request.metric_date,
      checksumSha256: sha256Hex(JSON.stringify(request)),
      importedBy: actorId,
    });
    insertMetricRows(
      db,
      resolved.map((metric) => ({
        workspaceId,
        sourceId,
        batchId,
        campaignId,
        channel: request.channel,
        metricDate: request.metric_date,
        metricName: metric.metricName,
        metricValue: metric.metricValue,
        unit: metric.unit,
        metricClass: metric.metricClass,
        isDemo: scope.isDemo,
      })),
    );
    logActivity(db, {
      workspaceId,
      actorType: 'user',
      actorId,
      action: 'manual.import',
      status: 'success',
      summary: `Manual entry for ${request.channel} on ${request.metric_date} (${resolved.length} metric value(s))`,
      metadata: {
        batchId,
        channel: request.channel,
        metricDate: request.metric_date,
        rowsInserted: resolved.length,
      },
    });
    return importBatchResultSchema.parse({
      batch_id: batchId,
      rows_inserted: resolved.length,
      rows_rejected: 0,
      date_min: request.metric_date,
      date_max: request.metric_date,
    });
  });

  return {
    ...result,
    data_mode: scope.dataMode,
  };
}
