/**
 * Ingestion audit helpers (plan section 4).
 *
 * Every imported metric row must trace back to its data source and its
 * import batch (rule R10): workspace -> data source -> import batch ->
 * daily metric, with campaigns linked where a row names one. All writes
 * happen inside a single transaction owned by the caller (see
 * runInTransaction), so a failed import leaves zero partial rows.
 */
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import {
  campaigns,
  dailyMetrics,
  dataSources,
  importBatches,
} from '../db/schema';
import type {
  Channel,
  DataMode,
  MetricClass,
  MetricUnit,
  SourceType,
} from '../schemas/shared';

/** SHA-256 hex digest of a file buffer or string (batch provenance). */
export function sha256Hex(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Run `fn` inside a better-sqlite3 transaction on the database's single
 * connection. Any throw rolls the whole transaction back. Nesting is
 * safe (better-sqlite3 uses savepoints for nested transaction calls).
 */
export function runInTransaction<T>(db: AppDatabase, fn: () => T): T {
  return db.$client.transaction(fn)();
}

export interface EnsureDataSourceOptions {
  workspaceId: string;
  channel: Channel;
  sourceType: SourceType;
  label: string;
}

/**
 * Find the data source for (workspace, channel, source type, label), or
 * create it. Repeated uploads of the same file share one source row and
 * get separate import batches, so provenance stays exact.
 */
export function ensureDataSource(
  db: AppDatabase,
  options: EnsureDataSourceOptions,
): string {
  const existing = db
    .select({ id: dataSources.id })
    .from(dataSources)
    .where(
      and(
        eq(dataSources.workspaceId, options.workspaceId),
        eq(dataSources.channel, options.channel),
        eq(dataSources.sourceType, options.sourceType),
        eq(dataSources.label, options.label),
      ),
    )
    .get();
  if (existing !== undefined) {
    return existing.id;
  }
  const id = randomUUID();
  db.insert(dataSources)
    .values({
      id,
      workspaceId: options.workspaceId,
      channel: options.channel,
      sourceType: options.sourceType,
      label: options.label,
      status: 'active',
    })
    .run();
  return id;
}

export interface RecordImportBatchOptions {
  workspaceId: string;
  sourceId: string;
  filename: string | null;
  rowCount: number;
  dateMin: string | null;
  dateMax: string | null;
  checksumSha256: string | null;
  importedBy: string;
}

/** Insert one import_batches row and return its id. */
export function recordImportBatch(
  db: AppDatabase,
  options: RecordImportBatchOptions,
): string {
  const id = randomUUID();
  db.insert(importBatches)
    .values({
      id,
      workspaceId: options.workspaceId,
      sourceId: options.sourceId,
      filename: options.filename,
      rowCount: options.rowCount,
      dateMin: options.dateMin,
      dateMax: options.dateMax,
      checksumSha256: options.checksumSha256,
      importedBy: options.importedBy,
      importedAt: new Date().toISOString(),
    })
    .run();
  return id;
}

export interface UpsertCampaignOptions {
  workspaceId: string;
  sourceId: string;
  channel: Channel;
  externalId?: string | null;
  name?: string | null;
  isDemo: 0 | 1;
  firstSeenAt: string;
  lastSeenAt: string;
}

/**
 * Find a campaign by (workspace, source, external id) — or, when no
 * external id exists, by (workspace, source, name with no external id) —
 * and widen its seen-date range; otherwise insert it. Returns the
 * campaign id, or null when neither an external id nor a name is given.
 * The seen-range update never touches is_demo, so the isolation
 * triggers cannot fire here.
 */
export function upsertCampaign(
  db: AppDatabase,
  options: UpsertCampaignOptions,
): string | null {
  const externalId = options.externalId ?? null;
  const name = options.name ?? null;
  if (externalId === null && name === null) {
    return null;
  }
  const conditions = [
    eq(campaigns.workspaceId, options.workspaceId),
    eq(campaigns.sourceId, options.sourceId),
  ];
  if (externalId !== null) {
    conditions.push(eq(campaigns.externalId, externalId));
  } else if (name !== null) {
    conditions.push(eq(campaigns.name, name), isNull(campaigns.externalId));
  } else {
    return null;
  }
  const existing = db
    .select()
    .from(campaigns)
    .where(and(...conditions))
    .get();
  if (existing !== undefined) {
    const firstSeenAt =
      existing.firstSeenAt === null || options.firstSeenAt < existing.firstSeenAt
        ? options.firstSeenAt
        : existing.firstSeenAt;
    const lastSeenAt =
      existing.lastSeenAt === null || options.lastSeenAt > existing.lastSeenAt
        ? options.lastSeenAt
        : existing.lastSeenAt;
    db.update(campaigns)
      .set({ firstSeenAt, lastSeenAt })
      .where(eq(campaigns.id, existing.id))
      .run();
    return existing.id;
  }
  const id = randomUUID();
  db.insert(campaigns)
    .values({
      id,
      workspaceId: options.workspaceId,
      sourceId: options.sourceId,
      channel: options.channel,
      externalId,
      name,
      status: 'active',
      isDemo: options.isDemo,
      firstSeenAt: options.firstSeenAt,
      lastSeenAt: options.lastSeenAt,
    })
    .run();
  return id;
}

export interface MetricInsertRow {
  workspaceId: string;
  sourceId: string;
  batchId: string;
  campaignId: string | null;
  channel: Channel;
  metricDate: string;
  metricName: string;
  metricValue: number;
  unit: MetricUnit;
  metricClass: MetricClass;
  isDemo: 0 | 1;
}

/** Insert metric rows in one statement. Returns the row count. */
export function insertMetricRows(
  db: AppDatabase,
  rows: readonly MetricInsertRow[],
): number {
  if (rows.length === 0) {
    return 0;
  }
  db.insert(dailyMetrics)
    .values(
      rows.map((row) => ({
        id: randomUUID(),
        ...row,
      })),
    )
    .run();
  return rows.length;
}

/** Shared shape of a successful import (plan section 5.2). */
export interface IngestResult {
  batch_id: string;
  rows_inserted: number;
  rows_rejected: number;
  date_min: string;
  date_max: string;
  data_mode: DataMode;
}
