/**
 * Deterministic fixtures with known ground truth (frozen by P1).
 *
 * Metric-name contract (shared with the KPI engine, P3, and the anomaly
 * detector, P4):
 * - spend_cents (currency_cents, kpi_input) — ad spend, channel meta_ads
 * - leads (count, kpi_input) — leads, channel crm_revenue
 * - new_customers (count, kpi_input) — customers, channel crm_revenue
 * - revenue_cents (currency_cents, kpi_input) — revenue, channel crm_revenue
 *
 * KPI fixture totals (10 days, 2026-10-01..2026-10-10):
 * spend 100,000 cents ($1,000), leads 40, customers 10, revenue 400,000
 * cents ($4,000) → cpl 2,500 cents, lead_to_customer_rate 0.25,
 * cac 10,000 cents, roas 4.0.
 *
 * Anomaly fixture (29 days, 2026-10-01..2026-10-29): 28-day flat baseline
 * of spend 2,000 cents/day with 1 lead/day (daily CPL 2,000 cents), then a
 * day-29 spike of spend 4,500 cents with 1 lead (daily CPL 4,500 cents).
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  campaigns,
  dailyMetrics,
  dataSources,
  importBatches,
  users,
  workspaces,
  type AppDatabase,
} from '@dmad/core';

export const FIXTURE_OWNER_ID = 'user_owner';
export const FIXTURE_WORKSPACE_REAL = 'ws_real';
export const FIXTURE_WORKSPACE_DEMO = 'ws_demo';

export interface SeededWorkspace {
  id: string;
  isDemo: 0 | 1;
  dataMode: 'demo' | 'real';
}

/** Ensure the shared fixture owner exists. Idempotent. */
export function ensureFixtureOwner(db: AppDatabase): void {
  db.insert(users)
    .values({
      id: FIXTURE_OWNER_ID,
      email: 'owner@example.test',
      name: 'Test Owner',
      role: 'owner',
    })
    .onConflictDoNothing()
    .run();
}

export interface SeedWorkspaceOptions {
  id: string;
  isDemo: 0 | 1;
  name?: string;
  slug?: string;
  currency?: string;
  monthlyBudgetCents?: number | null;
  aiDataConsent?: 0 | 1;
}

/** Create one workspace (owner is ensured first). */
export function seedWorkspace(
  db: AppDatabase,
  options: SeedWorkspaceOptions,
): SeededWorkspace {
  ensureFixtureOwner(db);
  db.insert(workspaces)
    .values({
      id: options.id,
      ownerId: FIXTURE_OWNER_ID,
      name: options.name ?? options.id,
      slug: options.slug ?? options.id,
      isDemo: options.isDemo,
      currency: options.currency ?? 'USD',
      monthlyBudgetCents: options.monthlyBudgetCents ?? null,
      aiDataConsent: options.aiDataConsent ?? 0,
    })
    .run();
  return {
    id: options.id,
    isDemo: options.isDemo,
    dataMode: options.isDemo === 1 ? 'demo' : 'real',
  };
}

export interface SourceAndBatch {
  sourceId: string;
  batchId: string;
}

/** Create one data source + one import batch for a workspace. */
export function seedSourceAndBatch(
  db: AppDatabase,
  options: {
    workspaceId: string;
    channel: string;
    sourceType?: string;
    filename?: string;
    dateMin?: string;
    dateMax?: string;
    rowCount?: number;
  },
): SourceAndBatch {
  const sourceId = randomUUID();
  const batchId = randomUUID();
  db.insert(dataSources)
    .values({
      id: sourceId,
      workspaceId: options.workspaceId,
      channel: options.channel,
      sourceType: options.sourceType ?? 'csv',
      label: options.filename ?? 'fixture.csv',
      status: 'active',
    })
    .run();
  db.insert(importBatches)
    .values({
      id: batchId,
      workspaceId: options.workspaceId,
      sourceId,
      filename: options.filename ?? 'fixture.csv',
      rowCount: options.rowCount ?? 0,
      dateMin: options.dateMin ?? null,
      dateMax: options.dateMax ?? null,
      importedBy: FIXTURE_OWNER_ID,
      importedAt: new Date().toISOString(),
    })
    .run();
  return { sourceId, batchId };
}

export interface MetricRowInput {
  workspaceId: string;
  sourceId: string;
  batchId: string;
  channel: string;
  metricDate: string;
  metricName: string;
  metricValue: number;
  unit: 'count' | 'currency_cents' | 'ratio';
  metricClass: 'kpi_input' | 'diagnostic' | 'signal';
  isDemo: 0 | 1;
  campaignId?: string | null;
}

/** Insert one daily_metrics row. */
export function insertMetric(db: AppDatabase, row: MetricRowInput): string {
  const id = randomUUID();
  db.insert(dailyMetrics)
    .values({
      id,
      workspaceId: row.workspaceId,
      sourceId: row.sourceId,
      batchId: row.batchId,
      campaignId: row.campaignId ?? null,
      channel: row.channel,
      metricDate: row.metricDate,
      metricName: row.metricName,
      metricValue: row.metricValue,
      unit: row.unit,
      metricClass: row.metricClass,
      isDemo: row.isDemo,
    })
    .run();
  return id;
}

/** Insert one campaigns row (used by trigger tests). */
export function insertCampaign(
  db: AppDatabase,
  row: {
    workspaceId: string;
    sourceId: string;
    channel?: string | null;
    name?: string | null;
    isDemo: 0 | 1;
  },
): string {
  const id = randomUUID();
  db.insert(campaigns)
    .values({
      id,
      workspaceId: row.workspaceId,
      sourceId: row.sourceId,
      channel: row.channel ?? null,
      name: row.name ?? null,
      isDemo: row.isDemo,
    })
    .run();
  return id;
}

function dateRange(startDay: number, count: number): string[] {
  const dates: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const day = startDay + i;
    dates.push(`2026-10-${String(day).padStart(2, '0')}`);
  }
  return dates;
}

export interface KpiFixtureResult {
  sourceId: string;
  batchId: string;
  spendCents: number;
  leads: number;
  customers: number;
  revenueCents: number;
}

/**
 * Seed the KPI ground-truth fixture: 10 days, spend $1,000, 40 leads,
 * 10 customers, $4,000 revenue. All rows carry the workspace's is_demo
 * flag. Returns the exact totals for assertions.
 */
export function seedKpiFixture(
  db: AppDatabase,
  workspaceId: string,
  isDemo: 0 | 1,
): KpiFixtureResult {
  const ads = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'meta_ads',
    filename: 'fixture-meta-ads.csv',
    dateMin: '2026-10-01',
    dateMax: '2026-10-10',
    rowCount: 10,
  });
  const crm = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'crm_revenue',
    filename: 'fixture-crm.csv',
    dateMin: '2026-10-01',
    dateMax: '2026-10-10',
    rowCount: 30,
  });
  for (const date of dateRange(1, 10)) {
    insertMetric(db, {
      workspaceId,
      sourceId: ads.sourceId,
      batchId: ads.batchId,
      channel: 'meta_ads',
      metricDate: date,
      metricName: 'spend_cents',
      metricValue: 10000,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo,
    });
    insertMetric(db, {
      workspaceId,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: date,
      metricName: 'leads',
      metricValue: 4,
      unit: 'count',
      metricClass: 'kpi_input',
      isDemo,
    });
    insertMetric(db, {
      workspaceId,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: date,
      metricName: 'new_customers',
      metricValue: 1,
      unit: 'count',
      metricClass: 'kpi_input',
      isDemo,
    });
    insertMetric(db, {
      workspaceId,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: date,
      metricName: 'revenue_cents',
      metricValue: 40000,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo,
    });
  }
  return {
    sourceId: ads.sourceId,
    batchId: ads.batchId,
    spendCents: 100000,
    leads: 40,
    customers: 10,
    revenueCents: 400000,
  };
}

export interface AnomalyFixtureResult {
  sourceId: string;
  batchId: string;
  baselineDays: number;
  spikeDate: string;
  baselineCplCents: number;
  spikeCplCents: number;
}

/**
 * Seed the anomaly ground-truth fixture: 28 flat baseline days (daily CPL
 * 2,000 cents) plus one spike day (daily CPL 4,500 cents on 2026-10-29).
 */
export function seedAnomalyFixture(
  db: AppDatabase,
  workspaceId: string,
  isDemo: 0 | 1,
): AnomalyFixtureResult {
  const ads = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'meta_ads',
    filename: 'fixture-anomaly-meta.csv',
    dateMin: '2026-10-01',
    dateMax: '2026-10-29',
    rowCount: 29,
  });
  const crm = seedSourceAndBatch(db, {
    workspaceId,
    channel: 'crm_revenue',
    filename: 'fixture-anomaly-crm.csv',
    dateMin: '2026-10-01',
    dateMax: '2026-10-29',
    rowCount: 29,
  });
  const writeDay = (date: string, spend: number) => {
    insertMetric(db, {
      workspaceId,
      sourceId: ads.sourceId,
      batchId: ads.batchId,
      channel: 'meta_ads',
      metricDate: date,
      metricName: 'spend_cents',
      metricValue: spend,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
      isDemo,
    });
    insertMetric(db, {
      workspaceId,
      sourceId: crm.sourceId,
      batchId: crm.batchId,
      channel: 'crm_revenue',
      metricDate: date,
      metricName: 'leads',
      metricValue: 1,
      unit: 'count',
      metricClass: 'kpi_input',
      isDemo,
    });
  };
  for (const date of dateRange(1, 28)) {
    writeDay(date, 2000);
  }
  writeDay('2026-10-29', 4500);
  return {
    sourceId: ads.sourceId,
    batchId: ads.batchId,
    baselineDays: 28,
    spikeDate: '2026-10-29',
    baselineCplCents: 2000,
    spikeCplCents: 4500,
  };
}

/** Fetch a workspace row by id (test convenience). */
export function getWorkspaceById(db: AppDatabase, id: string) {
  return db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, id))
    .get();
}
