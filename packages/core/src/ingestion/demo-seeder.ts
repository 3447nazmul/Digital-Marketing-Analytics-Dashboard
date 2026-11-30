/**
 * Demo workspace seeder (plan sections 2 and 4).
 *
 * Loads the deterministic seed files from the repo-root `seeds/`
 * directory into a brand-new workspace with is_demo = 1, using the
 * normal ingestCsv path with source_type 'demo' — so demo data is
 * isolated by the same triggers and guards as every other import (R6).
 *
 * Idempotent by slug: calling it twice for the same owner returns the
 * existing demo workspace without writing duplicate rows. The whole
 * first-time seed runs in one transaction: a failing seed file leaves
 * no half-seeded workspace behind.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import {
  goals,
  importBatches,
  users,
  workspaceMembers,
  workspaces,
} from '../db/schema';
import {
  channelSchema,
  currencySchema,
  hexColorSchema,
  kpiKeySchema,
  type Channel,
} from '../schemas/shared';
import { runInTransaction } from './audit';
import { ingestCsv } from './csv-parser';

/** Seed files in import order, with their channels. */
export const DEMO_SEED_FILES: ReadonlyArray<{
  filename: string;
  channel: Channel;
}> = [
  { filename: 'demo-ga4.csv', channel: 'ga4' },
  { filename: 'demo-google-ads.csv', channel: 'google_ads' },
  { filename: 'demo-meta-ads.csv', channel: 'meta_ads' },
  { filename: 'demo-social.csv', channel: 'social' },
  { filename: 'demo-email.csv', channel: 'email' },
  { filename: 'demo-seo.csv', channel: 'seo' },
  { filename: 'demo-crm-revenue.csv', channel: 'crm_revenue' },
];

const demoWorkspaceProfileSchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1),
  currency: currencySchema,
  timezone: z.string().min(1),
  monthly_budget_cents: z.number().int().nonnegative().nullable(),
  brand_primary_hex: hexColorSchema.nullable(),
  brand_accent_hex: hexColorSchema.nullable(),
  brand_logo_url: z.string().nullable(),
  ai_data_consent: z.literal(0),
  goals: z.array(
    z.object({
      channel: channelSchema.nullable(),
      kpi_key: kpiKeySchema,
      operator: z.enum(['lte', 'gte']),
      target_value: z.number().finite(),
      period: z.enum(['daily', 'weekly', 'monthly']),
    }),
  ),
});

/** Seeder failure: missing owner, unreadable seed files, bad profile. */
export class DemoSeederError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoSeederError';
  }
}

export interface DemoSeedResult {
  workspaceId: string;
  dataMode: 'demo';
  /** False when the demo workspace already existed (nothing written). */
  seeded: boolean;
  batchIds: string[];
  dateMin: string | null;
  dateMax: string | null;
}

/**
 * Resolve the seeds directory. Defaults to the repo-root `seeds/`
 * relative to this source file; override for tests and custom layouts.
 */
export function resolveSeedsDir(explicit?: string): string {
  if (explicit !== undefined && explicit !== '') {
    return explicit;
  }
  return join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..',
    '..',
    'seeds',
  );
}

function loadProfile(seedsDir: string) {
  let raw: string;
  try {
    raw = readFileSync(join(seedsDir, 'demo-workspace.json'), 'utf8');
  } catch (error) {
    throw new DemoSeederError(
      `cannot read demo-workspace.json in ${seedsDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new DemoSeederError(
      `demo-workspace.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const result = demoWorkspaceProfileSchema.safeParse(parsed);
  if (!result.success) {
    throw new DemoSeederError(
      `demo-workspace.json failed validation: ${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  }
  return result.data;
}

export function seedDemoWorkspace(
  db: AppDatabase,
  ownerId: string,
  options: { seedsDir?: string } = {},
): DemoSeedResult {
  const seedsDir = resolveSeedsDir(options.seedsDir);
  const profile = loadProfile(seedsDir);
  const owner = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, ownerId))
    .get();
  if (owner === undefined) {
    throw new DemoSeederError(`owner not found: ${ownerId}`);
  }
  const existing = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, profile.slug))
    .get();
  if (existing !== undefined) {
    const batches = db
      .select({
        id: importBatches.id,
        dateMin: importBatches.dateMin,
        dateMax: importBatches.dateMax,
      })
      .from(importBatches)
      .where(eq(importBatches.workspaceId, existing.id))
      .all();
    const mins = batches
      .map((batch) => batch.dateMin)
      .filter((value): value is string => value !== null);
    const maxes = batches
      .map((batch) => batch.dateMax)
      .filter((value): value is string => value !== null);
    return {
      workspaceId: existing.id,
      dataMode: 'demo',
      seeded: false,
      batchIds: batches.map((batch) => batch.id),
      dateMin: mins.length > 0 ? mins.reduce((a, b) => (a < b ? a : b)) : null,
      dateMax: maxes.length > 0 ? maxes.reduce((a, b) => (a > b ? a : b)) : null,
    };
  }

  return runInTransaction(db, () => {
    const workspaceId = randomUUID();
    db.insert(workspaces)
      .values({
        id: workspaceId,
        ownerId,
        name: profile.name,
        slug: profile.slug,
        isDemo: 1,
        currency: profile.currency,
        timezone: profile.timezone,
        monthlyBudgetCents: profile.monthly_budget_cents,
        brandLogoUrl: profile.brand_logo_url,
        brandPrimaryHex: profile.brand_primary_hex,
        brandAccentHex: profile.brand_accent_hex,
        aiDataConsent: 0,
      })
      .run();
    db.insert(workspaceMembers)
      .values({
        id: randomUUID(),
        workspaceId,
        userId: ownerId,
        role: 'owner',
      })
      .run();
    for (const goal of profile.goals) {
      db.insert(goals)
        .values({
          id: randomUUID(),
          workspaceId,
          channel: goal.channel,
          kpiKey: goal.kpi_key,
          operator: goal.operator,
          targetValue: goal.target_value,
          period: goal.period,
          active: 1,
        })
        .run();
    }
    const batchIds: string[] = [];
    let dateMin: string | null = null;
    let dateMax: string | null = null;
    for (const file of DEMO_SEED_FILES) {
      let buffer: Buffer;
      try {
        buffer = readFileSync(join(seedsDir, file.filename));
      } catch (error) {
        throw new DemoSeederError(
          `cannot read seed file ${file.filename}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const result = ingestCsv(db, workspaceId, file.channel, buffer, file.filename, ownerId, {
        sourceType: 'demo',
        label: file.filename,
      });
      batchIds.push(result.batch_id);
      if (dateMin === null || result.date_min < dateMin) {
        dateMin = result.date_min;
      }
      if (dateMax === null || result.date_max > dateMax) {
        dateMax = result.date_max;
      }
    }
    return {
      workspaceId,
      dataMode: 'demo' as const,
      seeded: true,
      batchIds,
      dateMin,
      dateMax,
    };
  });
}
