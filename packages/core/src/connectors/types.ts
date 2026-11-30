/**
 * Phase 2 live-connector contracts (plan sections 4 and 5, P11).
 *
 * The dashboard's v1 data paths are CSV, manual entry, and demo data
 * (R22: never fake a "live" connection). Live platform sync arrives in
 * Phase 2, using the owner's OWN OAuth apps (OpenADS/BYO-OAuth pattern,
 * R12): credentials are stored encrypted locally, never in a shared
 * broker or third-party warehouse.
 *
 * This module defines the shared ConnectorAdapter interface plus the
 * Phase 1 stub behaviour: every adapter reports
 * `phase_2_not_configured` and refuses to fetch, without ever making a
 * network call. Phase 2 replaces the stub fetch with real API calls
 * behind the same interface.
 */
import {
  dateRangeSchema,
  idSchema,
  type Channel,
  type MetricClass,
  type MetricUnit,
} from '../schemas/shared';
import type { OAuthTokenStore } from './oauth-store';

/** Platforms with a Phase 2 live-connector scaffold. */
export const CONNECTOR_PLATFORMS = [
  'ga4',
  'google_ads',
  'meta_ads',
  'search_console',
] as const;
export type ConnectorPlatform = (typeof CONNECTOR_PLATFORMS)[number];

/**
 * Dashboard channel each platform feeds. Search Console data is the SEO
 * channel (plan section 4: SEO KPIs are non-brand organic clicks); the
 * other platforms map to their own channel of the same name.
 */
export const CONNECTOR_CHANNELS: Record<ConnectorPlatform, Channel> = {
  ga4: 'ga4',
  google_ads: 'google_ads',
  meta_ads: 'meta_ads',
  search_console: 'seo',
};

/** Explicit status code for "live sync is not configured". */
export const PHASE_2_NOT_CONFIGURED = 'phase_2_not_configured' as const;
export type ConnectorStatusCode = typeof PHASE_2_NOT_CONFIGURED;

/**
 * Result of ConnectorAdapter.testConnection. Phase 1 stubs always
 * return the not-configured variant: no live connection is ever
 * claimed without a real, verified API call (R19, R22).
 */
export type ConnectionStatus =
  | {
      platform: ConnectorPlatform;
      connected: true;
      status: 'connected';
      detail: string;
    }
  | {
      platform: ConnectorPlatform;
      connected: false;
      status: ConnectorStatusCode;
      detail: string;
    };

/**
 * Thrown by ConnectorAdapter.fetchDailyMetrics (and any future live
 * operation) when the connector is not configured. Callers must treat
 * this as "no data available", never as empty data.
 */
export class ConnectorNotConfiguredError extends Error {
  readonly status: ConnectorStatusCode = PHASE_2_NOT_CONFIGURED;
  readonly platform: ConnectorPlatform;

  constructor(platform: ConnectorPlatform, detail: string) {
    super(
      `Connector ${platform} is not configured (phase_2_not_configured): ${detail}`,
    );
    this.name = 'ConnectorNotConfiguredError';
    this.platform = platform;
  }
}

/** Input to ConnectorAdapter.testConnection. */
export interface TestConnectionInput {
  workspaceId: string;
}

/** Input to ConnectorAdapter.fetchDailyMetrics. */
export interface FetchDailyMetricsInput {
  workspaceId: string;
  /** Inclusive start date, YYYY-MM-DD (real calendar date). */
  startDate: string;
  /** Inclusive end date, YYYY-MM-DD (real calendar date). */
  endDate: string;
}

/**
 * One day of platform metrics, ready for the ingestion audit path
 * (source + batch are assigned by the caller, never by the adapter).
 * Metric names must use the frozen per-platform names from the KPI
 * contract (R7): e.g. GA4 rows use ga4_key_events, never
 * google_ads_conversions.
 */
export interface ConnectorDailyMetric {
  channel: Channel;
  metricDate: string;
  metricName: string;
  metricValue: number;
  unit: MetricUnit;
  metricClass: MetricClass;
  campaignExternalId?: string | null;
  campaignName?: string | null;
}

/**
 * Shared live-connector interface (plan section 4). Implementations
 * must be read-only: fetching metrics only. They must never spend
 * money, edit campaigns, or message anyone (R14–R16, R18).
 */
export interface ConnectorAdapter {
  /** Platform identifier, e.g. 'ga4'. */
  readonly platform: ConnectorPlatform;
  /** Dashboard channel this platform feeds. */
  readonly channel: Channel;
  /** Human-readable platform name, e.g. 'Google Analytics 4'. */
  readonly displayName: string;

  /**
   * Check whether a live connection can be used. Phase 1 stubs always
   * report not-configured; they never claim a connection they did not
   * verify with a real API call.
   */
  testConnection(input: TestConnectionInput): Promise<ConnectionStatus>;

  /**
   * Fetch one row per (day, metric) for the inclusive date range.
   * Phase 1 stubs always throw ConnectorNotConfiguredError.
   */
  fetchDailyMetrics(
    input: FetchDailyMetricsInput,
  ): Promise<ConnectorDailyMetric[]>;
}

/**
 * Shared Phase 1 stub behaviour for all four platform adapters.
 * Validates its input against the frozen contracts, then reports the
 * connector as not configured — with a detail string that says whether
 * credentials are even stored, so the settings UI can tell "nothing
 * connected yet" apart from "credentials stored, live sync not built".
 * No network call is ever made.
 */
export abstract class BaseStubAdapter implements ConnectorAdapter {
  readonly platform: ConnectorPlatform;
  readonly channel: Channel;
  readonly displayName: string;
  protected readonly store: OAuthTokenStore;

  constructor(
    platform: ConnectorPlatform,
    displayName: string,
    store: OAuthTokenStore,
  ) {
    this.platform = platform;
    this.channel = CONNECTOR_CHANNELS[platform];
    this.displayName = displayName;
    this.store = store;
  }

  async testConnection(
    input: TestConnectionInput,
  ): Promise<ConnectionStatus> {
    const workspaceId = idSchema.parse(input.workspaceId);
    const hasCredentials = this.store.hasCredentials(
      workspaceId,
      this.platform,
    );
    return {
      platform: this.platform,
      connected: false,
      status: PHASE_2_NOT_CONFIGURED,
      detail: hasCredentials
        ? `${this.displayName} OAuth credentials are stored, but live sync is not implemented in Phase 1, so the connection was not verified and no API call was made.`
        : `No ${this.displayName} OAuth credentials are stored for this workspace. Live sync is a Phase 2 feature using the owner's own OAuth app.`,
    };
  }

  async fetchDailyMetrics(
    input: FetchDailyMetricsInput,
  ): Promise<ConnectorDailyMetric[]> {
    const workspaceId = idSchema.parse(input.workspaceId);
    // Validate the input contract first: a bad date range is a caller
    // bug and must be reported as one, not hidden behind the
    // not-configured error.
    dateRangeSchema.parse({
      start_date: input.startDate,
      end_date: input.endDate,
    });
    const hasCredentials = this.store.hasCredentials(
      workspaceId,
      this.platform,
    );
    throw new ConnectorNotConfiguredError(
      this.platform,
      hasCredentials
        ? `${this.displayName} OAuth credentials are stored, but live sync is not implemented in Phase 1, so no metrics were fetched and no API call was made.`
        : `No ${this.displayName} OAuth credentials are stored for this workspace. Live sync is a Phase 2 feature using the owner's own OAuth app.`,
    );
  }
}
