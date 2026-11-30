/**
 * Database schema — all tables from plan section 3.
 *
 * Conventions (frozen by P1, contract-first):
 * - Timestamps are ISO-8601 UTC strings (TEXT).
 * - Money is stored as integer minor units (e.g. cents) with a 3-letter
 *   ISO currency code on the workspace.
 * - Column names are snake_case in SQL; TypeScript properties are camelCase.
 * - `is_demo` is INTEGER 0/1, never a boolean, on every row that can carry
 *   demo data. Demo/real isolation (R6) is enforced by BEFORE INSERT
 *   triggers (see migrate.ts) plus the query-layer guard (demo-guard.ts).
 */
import { randomUUID } from 'node:crypto';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

function idColumn() {
  return text('id')
    .primaryKey()
    .$defaultFn(() => randomUUID());
}

function createdAtColumn() {
  return text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString());
}

export const users = sqliteTable('users', {
  id: idColumn(),
  email: text('email').notNull().unique(),
  name: text('name'),
  passwordHash: text('password_hash'),
  role: text('role').notNull(),
  createdAt: createdAtColumn(),
});

export const workspaces = sqliteTable('workspaces', {
  id: idColumn(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  isDemo: integer('is_demo').notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  timezone: text('timezone').notNull().default('UTC'),
  monthlyBudgetCents: integer('monthly_budget_cents'),
  brandLogoUrl: text('brand_logo_url'),
  brandPrimaryHex: text('brand_primary_hex'),
  brandAccentHex: text('brand_accent_hex'),
  aiDataConsent: integer('ai_data_consent').notNull().default(0),
  createdAt: createdAtColumn(),
});

export const workspaceMembers = sqliteTable('workspace_members', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  role: text('role').notNull(),
  createdAt: createdAtColumn(),
});

export const dataSources = sqliteTable('data_sources', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  channel: text('channel').notNull(),
  sourceType: text('source_type').notNull(),
  label: text('label'),
  status: text('status'),
  lastSyncedAt: text('last_synced_at'),
  encryptedCredentials: text('encrypted_credentials'),
});

export const importBatches = sqliteTable('import_batches', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  sourceId: text('source_id')
    .notNull()
    .references(() => dataSources.id),
  filename: text('filename'),
  rowCount: integer('row_count'),
  dateMin: text('date_min'),
  dateMax: text('date_max'),
  checksumSha256: text('checksum_sha256'),
  importedBy: text('imported_by'),
  importedAt: text('imported_at'),
});

export const campaigns = sqliteTable('campaigns', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  sourceId: text('source_id')
    .notNull()
    .references(() => dataSources.id),
  channel: text('channel'),
  externalId: text('external_id'),
  name: text('name'),
  status: text('status'),
  isDemo: integer('is_demo').notNull().default(0),
  firstSeenAt: text('first_seen_at'),
  lastSeenAt: text('last_seen_at'),
});

export const dailyMetrics = sqliteTable(
  'daily_metrics',
  {
    id: idColumn(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    sourceId: text('source_id')
      .notNull()
      .references(() => dataSources.id),
    batchId: text('batch_id')
      .notNull()
      .references(() => importBatches.id),
    campaignId: text('campaign_id').references(() => campaigns.id),
    channel: text('channel'),
    metricDate: text('metric_date'),
    metricName: text('metric_name'),
    metricValue: real('metric_value'),
    unit: text('unit'),
    metricClass: text('metric_class'),
    isDemo: integer('is_demo').notNull().default(0),
    createdAt: createdAtColumn(),
  },
  (table) => [
    index('daily_metrics_workspace_date_idx').on(
      table.workspaceId,
      table.metricDate,
    ),
    index('daily_metrics_workspace_metric_date_idx').on(
      table.workspaceId,
      table.metricName,
      table.metricDate,
    ),
  ],
);

export const goals = sqliteTable('goals', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  channel: text('channel'),
  kpiKey: text('kpi_key'),
  operator: text('operator'),
  targetValue: real('target_value'),
  period: text('period'),
  active: integer('active').notNull().default(1),
  createdAt: createdAtColumn(),
});

export const alerts = sqliteTable('alerts', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  type: text('type'),
  severity: text('severity'),
  channel: text('channel'),
  kpiKey: text('kpi_key'),
  title: text('title'),
  explanation: text('explanation'),
  observedValue: real('observed_value'),
  expectedValue: real('expected_value'),
  dateRangeStart: text('date_range_start'),
  dateRangeEnd: text('date_range_end'),
  status: text('status'),
  createdAt: createdAtColumn(),
});

export const recommendations = sqliteTable('recommendations', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  title: text('title'),
  rationale: text('rationale'),
  actionType: text('action_type'),
  expectedImpactScore: real('expected_impact_score'),
  evidenceJson: text('evidence_json'),
  status: text('status'),
  decidedBy: text('decided_by'),
  decidedAt: text('decided_at'),
  createdAt: createdAtColumn(),
});

export const reports = sqliteTable('reports', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  title: text('title'),
  periodStart: text('period_start'),
  periodEnd: text('period_end'),
  snapshotJson: text('snapshot_json'),
  aiSummary: text('ai_summary'),
  pdfPath: text('pdf_path'),
  shareTokenHash: text('share_token_hash'),
  shareExpiresAt: text('share_expires_at'),
  createdBy: text('created_by'),
  createdAt: createdAtColumn(),
});

export const webhookSubscriptions = sqliteTable('webhook_subscriptions', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  url: text('url'),
  secretEncrypted: text('secret_encrypted'),
  eventsJson: text('events_json'),
  active: integer('active').notNull().default(1),
  createdAt: createdAtColumn(),
});

export const apiKeys = sqliteTable('api_keys', {
  id: idColumn(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  name: text('name'),
  keyPrefix: text('key_prefix'),
  keyHash: text('key_hash'),
  scopesJson: text('scopes_json'),
  lastUsedAt: text('last_used_at'),
  createdAt: createdAtColumn(),
});

export const activityLog = sqliteTable(
  'activity_log',
  {
    id: idColumn(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorType: text('actor_type'),
    actorId: text('actor_id'),
    action: text('action'),
    status: text('status'),
    summary: text('summary'),
    metadataJson: text('metadata_json'),
    createdAt: createdAtColumn(),
  },
  (table) => [
    index('activity_log_workspace_created_idx').on(
      table.workspaceId,
      table.createdAt,
    ),
  ],
);

export const jobRuns = sqliteTable('job_runs', {
  id: idColumn(),
  jobName: text('job_name'),
  workspaceId: text('workspace_id').references(() => workspaces.id),
  lockKey: text('lock_key').notNull().unique(),
  status: text('status'),
  attempt: integer('attempt'),
  nextRetryAt: text('next_retry_at'),
  errorMessage: text('error_message'),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
});
