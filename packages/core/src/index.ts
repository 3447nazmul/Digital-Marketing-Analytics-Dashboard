/**
 * @dmad/core — shared domain engine for the Digital Marketing Analytics
 * Dashboard. Public barrel: database, frozen Zod contracts, activity log.
 * Later parts add ingestion, KPI, alerts, AI, reports, webhooks, and
 * connectors modules under src/ and export them here.
 */
export * from './db/client';
export * from './db/demo-guard';
export * from './db/migrate';
export * from './db/schema';
export * from './schemas/shared';
export * from './schemas/ingestion';
export * from './schemas/kpi';
export * from './schemas/alerts';
export * from './schemas/webhooks';
export * from './schemas/api';
export * from './activity/logger';
export * from './scopes';
export * from './ingestion/audit';
export * from './ingestion/csv-parser';
export * from './ingestion/demo-seeder';
export * from './ingestion/manual-entry';
export * from './kpi/channels';
export * from './kpi/engine';
export * from './kpi/pacing';
export * from './ai/context';
export * from './ai/gemini-client';
export * from './ai/privacy-filter';
export * from './ai/analyst';
export * from './ai/qa-engine';
export * from './ai/recommender';
export * from './reports/builder';
export * from './reports/emailer';
export * from './reports/format';
export * from './reports/pdf-renderer';
export * from './alerts/anomaly-detector';
export * from './alerts/dispatcher';
export * from './alerts/goals-engine';
export * from './webhooks/events';
export * from './webhooks/secrets';
export * from './webhooks/sender';
export * from './connectors/types';
export * from './connectors/oauth-store';
export * from './connectors/ga4';
export * from './connectors/google-ads';
export * from './connectors/meta-ads';
export * from './connectors/search-console';
