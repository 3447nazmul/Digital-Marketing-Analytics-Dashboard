/**
 * Channel-aware CSV parsing and CSV import (plan sections 4 and 8-P2).
 *
 * Import policy (deliberate, documented in docs/csv-templates.md):
 * - Structural problems (Papa parse errors, missing/duplicate/unknown
 *   columns, no `date` column, no recognised metric column, empty file)
 *   reject the WHOLE file with CsvFileError; nothing is written.
 * - Row problems (bad date, bad number, negative spend, out-of-range
 *   ratio, a line with no usable metrics) reject that LINE only. The
 *   rejected lines are reported with exact 1-based line numbers
 *   (header is line 1) and the good lines import in one transaction.
 * - If every data line is rejected, CsvImportRejectedError is thrown and
 *   nothing is written (zero partial garbage).
 * - Money rule (R11): CSV money columns (`spend`, `cpm`, `revenue`) are
 *   in major currency units (12.50 = $12.50) and are converted to integer
 *   minor units (1250 cents). Columns already suffixed `_cents` are
 *   integer minor units as-is. Both spellings for the same metric in one
 *   file is an ambiguity error.
 * - Line numbers count CSV records (header = line 1). A quoted field
 *   containing an embedded newline makes the reported number the record
 *   number, not the physical line number; plain exports are unaffected.
 * - All-empty rows are skipped. Unknown columns are rejected, never
 *   silently ignored: a silently dropped column would hide data loss.
 */
import Papa from 'papaparse';
import type { AppDatabase } from '../db/client';
import { requireWorkspaceScope } from '../db/demo-guard';
import { logActivity } from '../activity/logger';
import { importBatchResultSchema } from '../schemas/ingestion';
import {
  channelSchema,
  isValidCalendarDate,
  type Channel,
  type DataMode,
  type MetricClass,
  type MetricUnit,
} from '../schemas/shared';
import {
  ensureDataSource,
  insertMetricRows,
  recordImportBatch,
  runInTransaction,
  sha256Hex,
  upsertCampaign,
  type IngestResult,
} from './audit';

export type ValueKind = 'count' | 'ratio' | 'money-major' | 'money-minor';

export interface ChannelColumnSpec {
  /** Canonical header name (after normalisation). */
  readonly name: string;
  /** Alternate header spellings that map to this column. */
  readonly aliases: readonly string[];
  /** Metric name written to daily_metrics. */
  readonly metricName: string;
  readonly unit: MetricUnit;
  readonly metricClass: MetricClass;
  readonly kind: ValueKind;
  readonly min?: number;
  readonly max?: number;
  readonly exclusiveMin?: boolean;
  readonly exclusiveMax?: boolean;
}

export interface SpecialColumnSpec {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly role: 'date' | 'campaign-name' | 'campaign-id';
}

export interface ChannelSpec {
  readonly metrics: readonly ChannelColumnSpec[];
  readonly specials: readonly SpecialColumnSpec[];
}

const DATE_SPEC: SpecialColumnSpec = {
  name: 'date',
  aliases: ['day'],
  role: 'date',
};

const CAMPAIGN_NAME_SPEC: SpecialColumnSpec = {
  name: 'campaign',
  aliases: ['campaign_name', 'ad_campaign'],
  role: 'campaign-name',
};

/** CRM/revenue files name the traffic source, which becomes the campaign. */
const SOURCE_NAME_SPEC: SpecialColumnSpec = {
  name: 'source',
  aliases: ['campaign', 'campaign_name'],
  role: 'campaign-name',
};

const CAMPAIGN_ID_SPEC: SpecialColumnSpec = {
  name: 'campaign_id',
  aliases: ['campaignid', 'external_id'],
  role: 'campaign-id',
};

function countSpec(
  name: string,
  metricName: string,
  metricClass: MetricClass,
  aliases: readonly string[] = [],
): ChannelColumnSpec {
  return {
    name,
    aliases,
    metricName,
    unit: 'count',
    metricClass,
    kind: 'count',
    min: 0,
  };
}

function moneyMajorSpec(
  name: string,
  metricName: string,
  metricClass: MetricClass,
  aliases: readonly string[] = [],
): ChannelColumnSpec {
  return {
    name,
    aliases,
    metricName,
    unit: 'currency_cents',
    metricClass,
    kind: 'money-major',
    min: 0,
  };
}

function moneyMinorSpec(
  name: string,
  metricName: string,
  metricClass: MetricClass,
): ChannelColumnSpec {
  return {
    name,
    aliases: [],
    metricName,
    unit: 'currency_cents',
    metricClass,
    kind: 'money-minor',
    min: 0,
  };
}

function ratioSpec(
  name: string,
  metricName: string,
  metricClass: MetricClass,
  min: number,
  max: number | undefined,
  exclusiveMin = false,
): ChannelColumnSpec {
  return {
    name,
    aliases: [],
    metricName,
    unit: 'ratio',
    metricClass,
    kind: 'ratio',
    min,
    max,
    exclusiveMin,
  };
}

/**
 * Canonical column spec per channel. Metric names follow the frozen
 * fixture contract (spend_cents / leads / new_customers / revenue_cents)
 * and the per-channel names from plan section 4; platform metrics keep
 * distinct names (R7) and vanity metrics stay signals (R8), with email
 * open rate diagnostic-only (R9).
 */
export const CHANNEL_COLUMN_SPECS: Record<Channel, ChannelSpec> = {
  ga4: {
    specials: [DATE_SPEC],
    metrics: [
      countSpec('sessions', 'sessions', 'diagnostic'),
      countSpec('key_events', 'ga4_key_events', 'kpi_input'),
      ratioSpec('bounce_rate', 'bounce_rate', 'diagnostic', 0, 1),
      countSpec('organic_key_events', 'ga4_organic_key_events', 'kpi_input'),
    ],
  },
  google_ads: {
    specials: [DATE_SPEC, CAMPAIGN_NAME_SPEC, CAMPAIGN_ID_SPEC],
    metrics: [
      moneyMajorSpec('spend', 'spend_cents', 'kpi_input'),
      moneyMinorSpec('spend_cents', 'spend_cents', 'kpi_input'),
      countSpec('impressions', 'impressions', 'signal'),
      countSpec('clicks', 'clicks', 'signal'),
      countSpec('conversions', 'google_ads_conversions', 'kpi_input'),
    ],
  },
  meta_ads: {
    specials: [DATE_SPEC, CAMPAIGN_NAME_SPEC, CAMPAIGN_ID_SPEC],
    metrics: [
      moneyMajorSpec('spend', 'spend_cents', 'kpi_input'),
      moneyMinorSpec('spend_cents', 'spend_cents', 'kpi_input'),
      countSpec('impressions', 'impressions', 'signal'),
      countSpec('reach', 'reach', 'signal'),
      countSpec('likes', 'likes', 'signal'),
      countSpec('results', 'meta_results', 'kpi_input'),
      ratioSpec('frequency', 'frequency', 'diagnostic', 0, undefined),
      moneyMajorSpec('cpm', 'meta_cpm', 'diagnostic'),
    ],
  },
  social: {
    specials: [DATE_SPEC, CAMPAIGN_NAME_SPEC, CAMPAIGN_ID_SPEC],
    metrics: [
      moneyMajorSpec('spend', 'spend_cents', 'kpi_input'),
      moneyMinorSpec('spend_cents', 'spend_cents', 'kpi_input'),
      countSpec('followers', 'followers', 'signal'),
      countSpec('impressions', 'impressions', 'signal'),
      countSpec('likes', 'likes', 'signal'),
      countSpec('reach', 'reach', 'signal'),
      countSpec('leads', 'linkedin_leads', 'kpi_input'),
    ],
  },
  email: {
    specials: [DATE_SPEC, CAMPAIGN_NAME_SPEC, CAMPAIGN_ID_SPEC],
    metrics: [
      countSpec('sends', 'email_sends', 'diagnostic'),
      countSpec('opens', 'email_opens', 'diagnostic'),
      ratioSpec('open_rate', 'email_open_rate', 'diagnostic', 0, 1),
      countSpec('unique_clicks', 'email_unique_clicks', 'kpi_input'),
      countSpec('conversions', 'email_conversions', 'kpi_input'),
      countSpec('unsubscribes', 'email_unsubscribes', 'kpi_input'),
    ],
  },
  seo: {
    specials: [DATE_SPEC],
    metrics: [
      countSpec('clicks', 'seo_non_brand_organic_clicks', 'kpi_input'),
      countSpec('impressions', 'seo_impressions', 'signal'),
      ratioSpec('avg_position', 'seo_avg_position', 'diagnostic', 0, undefined, true),
      ratioSpec('ctr', 'seo_ctr', 'diagnostic', 0, 1),
    ],
  },
  crm_revenue: {
    specials: [DATE_SPEC, SOURCE_NAME_SPEC, CAMPAIGN_ID_SPEC],
    metrics: [
      countSpec('leads', 'leads', 'kpi_input'),
      countSpec('new_customers', 'new_customers', 'kpi_input'),
      moneyMajorSpec('revenue', 'revenue_cents', 'kpi_input'),
      moneyMinorSpec('revenue_cents', 'revenue_cents', 'kpi_input'),
    ],
  },
};

/** Global metric-name catalog (first definition wins; see conflict test). */
export interface KnownMetricInfo {
  readonly metricName: string;
  readonly unit: MetricUnit;
  readonly metricClass: MetricClass;
  readonly kind: ValueKind;
  readonly min?: number;
  readonly max?: number;
  readonly exclusiveMin?: boolean;
  readonly exclusiveMax?: boolean;
}

function buildKnownMetrics(): ReadonlyMap<string, KnownMetricInfo> {
  const catalog = new Map<string, KnownMetricInfo>();
  const channels: readonly Channel[] = [
    'ga4',
    'google_ads',
    'meta_ads',
    'social',
    'email',
    'seo',
    'crm_revenue',
  ];
  for (const channel of channels) {
    for (const spec of CHANNEL_COLUMN_SPECS[channel].metrics) {
      const previous = catalog.get(spec.metricName);
      // `spend` (major units) and `spend_cents` (minor units) share one
      // metric name. The minor-unit spelling carries the stricter rule
      // (integer minor units, R11), so it wins the catalog entry when
      // both spellings exist; unit and class agree either way.
      const stricterMinor =
        previous !== undefined &&
        previous.kind === 'money-major' &&
        spec.kind === 'money-minor';
      if (previous === undefined || stricterMinor) {
        catalog.set(spec.metricName, {
          metricName: spec.metricName,
          unit: spec.unit,
          metricClass: spec.metricClass,
          kind: spec.kind,
          min: spec.min,
          max: spec.max,
          exclusiveMin: spec.exclusiveMin,
          exclusiveMax: spec.exclusiveMax,
        });
      }
    }
  }
  return catalog;
}

export const KNOWN_METRICS: ReadonlyMap<string, KnownMetricInfo> =
  buildKnownMetrics();

/**
 * Validate one numeric metric value against its kind/bounds.
 * Returns an error message, or null when the value is acceptable.
 * Shared by the CSV parser and manual entry so both enforce the same
 * rules (R11: integer minor units; counts are whole numbers).
 */
export function checkNumericValue(
  kind: ValueKind,
  value: number,
  bounds: {
    min?: number;
    max?: number;
    exclusiveMin?: boolean;
    exclusiveMax?: boolean;
  },
): string | null {
  if (!Number.isFinite(value)) {
    return 'value must be a finite number';
  }
  if (kind === 'count' || kind === 'money-minor') {
    if (!Number.isInteger(value)) {
      return 'value must be a whole number';
    }
  }
  if (bounds.min !== undefined) {
    if (bounds.exclusiveMin === true ? value <= bounds.min : value < bounds.min) {
      return `value must be greater than ${bounds.min}`;
    }
  }
  if (bounds.max !== undefined) {
    if (bounds.exclusiveMax === true ? value >= bounds.max : value > bounds.max) {
      return `value must be at most ${bounds.max}`;
    }
  }
  return null;
}

/** Whole-file rejection: the file structure itself is untrustworthy. */
export class CsvFileError extends Error {
  readonly channel: Channel;
  readonly problems: readonly string[];

  constructor(channel: Channel, problems: readonly string[]) {
    super(`CSV rejected for channel ${channel}: ${problems.join('; ')}`);
    this.name = 'CsvFileError';
    this.channel = channel;
    this.problems = problems;
  }
}

/** Every data line failed: nothing was written. */
export class CsvImportRejectedError extends Error {
  readonly rejected: readonly CsvRowError[];

  constructor(rejected: readonly CsvRowError[]) {
    super(
      `CSV import rejected: all ${rejected.length} data line(s) failed validation, 0 rows written`,
    );
    this.name = 'CsvImportRejectedError';
    this.rejected = rejected;
  }
}

export interface ParsedMetric {
  metricName: string;
  metricValue: number;
  unit: MetricUnit;
  metricClass: MetricClass;
}

export interface ParsedCsvRow {
  lineNumber: number;
  metricDate: string;
  campaignName?: string;
  campaignExternalId?: string;
  metrics: ParsedMetric[];
}

export interface CsvRowError {
  lineNumber: number;
  column?: string;
  message: string;
}

export interface CsvParseResult {
  rows: ParsedCsvRow[];
  rejected: CsvRowError[];
}

const DECIMAL_RE = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/** Normalise a header cell for matching: case/space/dash-insensitive. */
export function normalizeHeader(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

interface ColumnMapping {
  metric?: ChannelColumnSpec;
  special?: SpecialColumnSpec;
}

function findMetricSpec(
  spec: ChannelSpec,
  normalized: string,
): ChannelColumnSpec | undefined {
  return spec.metrics.find(
    (candidate) =>
      candidate.name === normalized || candidate.aliases.includes(normalized),
  );
}

function findSpecialSpec(
  spec: ChannelSpec,
  normalized: string,
): SpecialColumnSpec | undefined {
  return spec.specials.find(
    (candidate) =>
      candidate.name === normalized || candidate.aliases.includes(normalized),
  );
}

/**
 * Parse CSV text into validated metric rows without touching the
 * database. Pure function: safe to call for previews and dry runs.
 */
export function parseChannelCsv(
  channel: Channel,
  input: Buffer | string,
): CsvParseResult {
  channelSchema.parse(channel);
  const text = (
    typeof input === 'string' ? input : input.toString('utf8')
  ).replace(/^\uFEFF/, '');
  if (text.trim() === '') {
    throw new CsvFileError(channel, ['file is empty']);
  }
  const spec = CHANNEL_COLUMN_SPECS[channel];
  const parsed = Papa.parse<string[]>(text, {
    header: false,
    delimiter: ',',
    skipEmptyLines: false,
    dynamicTyping: false,
  });
  // Papa reports UndetectableDelimiter only when it must guess; the
  // explicit delimiter above removes that warning. Any remaining parse
  // error (bad quotes, field-count mismatch) means the structure itself
  // cannot be trusted, so the whole file is rejected.
  const fatalErrors = parsed.errors.filter(
    (error) => error.code !== 'UndetectableDelimiter',
  );
  if (fatalErrors.length > 0) {
    throw new CsvFileError(
      channel,
      fatalErrors.map((error) => {
        const line = error.row === undefined ? '?' : String(error.row + 1);
        return `line ${line}: ${error.message} (${error.code})`;
      }),
    );
  }
  const records = parsed.data;
  const header = records[0];
  if (header === undefined || header.every((cell) => cell.trim() === '')) {
    throw new CsvFileError(channel, ['first line must be the header row']);
  }

  // Map header columns; structural problems reject the whole file.
  const problems: string[] = [];
  const mapping: ColumnMapping[] = [];
  const seenHeaders = new Map<string, string>();
  const seenMetricNames = new Map<string, string>();
  header.forEach((cell, index) => {
    const normalized = normalizeHeader(cell);
    if (normalized === '') {
      problems.push(`empty header cell at column ${index + 1}`);
      mapping.push({});
      return;
    }
    const previous = seenHeaders.get(normalized);
    if (previous !== undefined) {
      problems.push(
        `duplicate column "${cell}" (same as "${previous}" after normalisation)`,
      );
      mapping.push({});
      return;
    }
    seenHeaders.set(normalized, cell);
    const metric = findMetricSpec(spec, normalized);
    if (metric !== undefined) {
      const firstColumn = seenMetricNames.get(metric.metricName);
      if (firstColumn !== undefined) {
        problems.push(
          `columns "${firstColumn}" and "${cell}" both map to metric "${metric.metricName}"`,
        );
        mapping.push({});
        return;
      }
      seenMetricNames.set(metric.metricName, cell);
      mapping.push({ metric });
      return;
    }
    const special = findSpecialSpec(spec, normalized);
    if (special !== undefined) {
      mapping.push({ special });
      return;
    }
    problems.push(`unknown column "${cell}" for channel ${channel}`);
    mapping.push({});
  });
  const hasDate = mapping.some(
    (entry) => entry.special?.role === 'date',
  );
  if (!hasDate) {
    problems.push('missing required column: date');
  }
  if (!mapping.some((entry) => entry.metric !== undefined)) {
    problems.push(`no recognised metric columns for channel ${channel}`);
  }
  if (problems.length > 0) {
    throw new CsvFileError(channel, problems);
  }

  const rows: ParsedCsvRow[] = [];
  const rejected: CsvRowError[] = [];
  for (let index = 1; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) {
      continue;
    }
    const lineNumber = index + 1;
    if (record.every((cell) => cell.trim() === '')) {
      continue;
    }
    if (record.length !== header.length) {
      rejected.push({
        lineNumber,
        message: `expected ${header.length} columns, found ${record.length}`,
      });
      continue;
    }
    const lineErrors: CsvRowError[] = [];
    let metricDate: string | undefined;
    let campaignName: string | undefined;
    let campaignExternalId: string | undefined;
    const metrics: ParsedMetric[] = [];
    mapping.forEach((entry, columnIndex) => {
      const rawCell = record[columnIndex] ?? '';
      const cell = rawCell.trim();
      if (entry.special !== undefined) {
        if (entry.special.role === 'date') {
          if (cell === '') {
            lineErrors.push({ lineNumber, column: 'date', message: 'missing date' });
          } else if (!isValidCalendarDate(cell)) {
            lineErrors.push({
              lineNumber,
              column: 'date',
              message: `invalid date: "${cell}"`,
            });
          } else {
            metricDate = cell;
          }
        } else if (entry.special.role === 'campaign-name') {
          if (cell !== '') {
            campaignName = cell;
          }
        } else if (cell !== '') {
          campaignExternalId = cell;
        }
        return;
      }
      const metricSpec = entry.metric;
      if (metricSpec === undefined) {
        return;
      }
      if (cell === '') {
        return;
      }
      if (!DECIMAL_RE.test(cell)) {
        lineErrors.push({
          lineNumber,
          column: metricSpec.name,
          message: `invalid number: "${cell}"`,
        });
        return;
      }
      const rawValue = Number(cell);
      const violation = checkNumericValue(metricSpec.kind, rawValue, metricSpec);
      if (violation !== null) {
        lineErrors.push({
          lineNumber,
          column: metricSpec.name,
          message: `${violation} (got ${cell})`,
        });
        return;
      }
      const metricValue =
        metricSpec.kind === 'money-major'
          ? Math.round(rawValue * 100)
          : rawValue;
      metrics.push({
        metricName: metricSpec.metricName,
        metricValue,
        unit: metricSpec.unit,
        metricClass: metricSpec.metricClass,
      });
    });
    if (lineErrors.length > 0) {
      rejected.push(...lineErrors);
      continue;
    }
    if (metricDate === undefined) {
      rejected.push({
        lineNumber,
        column: 'date',
        message: 'missing date',
      });
      continue;
    }
    if (metrics.length === 0) {
      rejected.push({
        lineNumber,
        message: 'no metric values on this line',
      });
      continue;
    }
    rows.push({
      lineNumber,
      metricDate,
      ...(campaignName !== undefined ? { campaignName } : {}),
      ...(campaignExternalId !== undefined ? { campaignExternalId } : {}),
      metrics,
    });
  }
  return { rows, rejected };
}

export interface IngestCsvOptions {
  /** Data-source type recorded for the import. Demo seeds use 'demo'. */
  sourceType?: 'csv' | 'demo';
  /** Override for the data_sources label (defaults to the filename). */
  label?: string;
}

export interface IngestCsvResult extends IngestResult {
  /** Per-line problems for the rows that were skipped. */
  rejected: CsvRowError[];
}

/**
 * Import one CSV file into a workspace: parse, validate, and write the
 * data source, import batch, campaigns, and metric rows in ONE
 * transaction, then log the import. The rows carry the workspace's
 * is_demo flag, so the isolation triggers can never see a mismatch.
 *
 * No deduplication in v1: re-importing the same file creates a second
 * batch (the checksum is recorded so a later part can dedupe).
 */
export function ingestCsv(
  db: AppDatabase,
  workspaceId: string,
  channel: Channel,
  input: Buffer | string,
  filename: string,
  actorId: string,
  options: IngestCsvOptions = {},
): IngestCsvResult {
  if (filename.trim() === '') {
    throw new CsvFileError(channel, ['filename must not be empty']);
  }
  const scope = requireWorkspaceScope(db, workspaceId);
  const parsed = parseChannelCsv(channel, input);
  if (parsed.rows.length === 0) {
    throw new CsvImportRejectedError(parsed.rejected);
  }
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  const checksum = sha256Hex(buffer);
  const totalMetrics = parsed.rows.reduce(
    (sum, row) => sum + row.metrics.length,
    0,
  );
  const dates = parsed.rows.map((row) => row.metricDate);
  const dateMin = dates.reduce((a, b) => (a < b ? a : b));
  const dateMax = dates.reduce((a, b) => (a > b ? a : b));
  const rejectedLines = new Set(parsed.rejected.map((error) => error.lineNumber));

  const result = runInTransaction(db, () => {
    const sourceType = options.sourceType ?? 'csv';
    const sourceId = ensureDataSource(db, {
      workspaceId,
      channel,
      sourceType,
      label: options.label ?? filename,
    });
    // One campaign row per (external id, name) group, spanning the
    // full date range of its rows in this file.
    const campaignSpans = new Map<
      string,
      {
        externalId: string | null;
        name: string | null;
        firstSeenAt: string;
        lastSeenAt: string;
      }
    >();
    for (const row of parsed.rows) {
      const key = `${row.campaignExternalId ?? ''}\n${row.campaignName ?? ''}`;
      const span = campaignSpans.get(key);
      if (span === undefined) {
        campaignSpans.set(key, {
          externalId: row.campaignExternalId ?? null,
          name: row.campaignName ?? null,
          firstSeenAt: row.metricDate,
          lastSeenAt: row.metricDate,
        });
      } else {
        if (row.metricDate < span.firstSeenAt) {
          span.firstSeenAt = row.metricDate;
        }
        if (row.metricDate > span.lastSeenAt) {
          span.lastSeenAt = row.metricDate;
        }
      }
    }
    const campaignIds = new Map<string, string | null>();
    for (const [key, span] of campaignSpans) {
      campaignIds.set(
        key,
        upsertCampaign(db, {
          workspaceId,
          sourceId,
          channel,
          externalId: span.externalId,
          name: span.name,
          isDemo: scope.isDemo,
          firstSeenAt: span.firstSeenAt,
          lastSeenAt: span.lastSeenAt,
        }),
      );
    }
    const batchId = recordImportBatch(db, {
      workspaceId,
      sourceId,
      filename,
      rowCount: totalMetrics,
      dateMin,
      dateMax,
      checksumSha256: checksum,
      importedBy: actorId,
    });
    const metricRows = parsed.rows.flatMap((row) =>
      row.metrics.map((metric) => ({
        workspaceId,
        sourceId,
        batchId,
        campaignId:
          campaignIds.get(
            `${row.campaignExternalId ?? ''}\n${row.campaignName ?? ''}`,
          ) ?? null,
        channel,
        metricDate: row.metricDate,
        metricName: metric.metricName,
        metricValue: metric.metricValue,
        unit: metric.unit,
        metricClass: metric.metricClass,
        isDemo: scope.isDemo,
      })),
    );
    insertMetricRows(db, metricRows);
    logActivity(db, {
      workspaceId,
      actorType: 'user',
      actorId,
      action: sourceType === 'demo' ? 'demo.seed' : 'csv.import',
      status: 'success',
      summary: `Imported ${filename} (${totalMetrics} metric rows, ${rejectedLines.size} line(s) rejected)`,
      metadata: {
        batchId,
        channel,
        filename,
        rowsInserted: totalMetrics,
        rowsRejected: rejectedLines.size,
        dateMin,
        dateMax,
      },
    });
    return importBatchResultSchema.parse({
      batch_id: batchId,
      rows_inserted: totalMetrics,
      rows_rejected: rejectedLines.size,
      date_min: dateMin,
      date_max: dateMax,
    });
  });

  return {
    ...result,
    data_mode: scope.dataMode as DataMode,
    rejected: parsed.rejected,
  };
}
