/**
 * Connector stub tests (P11 acceptance criteria, plan section 8).
 *
 * Phase 1 stubs must report phase_2_not_configured and refuse to fetch
 * without ever making a network call. No live API, OAuth flow, or
 * credential exchange is exercised here — there is none to exercise.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CONNECTOR_CHANNELS,
  CONNECTOR_PLATFORMS,
  ConnectorNotConfiguredError,
  createGa4Adapter,
  createGoogleAdsAdapter,
  createMetaAdsAdapter,
  createSearchConsoleAdapter,
  GA4_REQUIRED_SCOPES,
  GOOGLE_ADS_REQUIRED_SCOPES,
  META_ADS_REQUIRED_SCOPES,
  OAuthTokenStore,
  SEARCH_CONSOLE_REQUIRED_SCOPES,
  type ConnectorAdapter,
  type ConnectorPlatform,
} from '@dmad/core';
import { createTestDb, seedWorkspace, type TestDb } from '@dmad/test-utils';

const WORKSPACE = 'ws_connectors';

interface AdapterCase {
  platform: ConnectorPlatform;
  channel: string;
  displayName: string;
  create: (store: OAuthTokenStore) => ConnectorAdapter;
}

const ADAPTER_CASES: AdapterCase[] = [
  {
    platform: 'ga4',
    channel: 'ga4',
    displayName: 'Google Analytics 4',
    create: createGa4Adapter,
  },
  {
    platform: 'google_ads',
    channel: 'google_ads',
    displayName: 'Google Ads',
    create: createGoogleAdsAdapter,
  },
  {
    platform: 'meta_ads',
    channel: 'meta_ads',
    displayName: 'Meta Ads',
    create: createMetaAdsAdapter,
  },
  {
    platform: 'search_console',
    channel: 'seo',
    displayName: 'Google Search Console',
    create: createSearchConsoleAdapter,
  },
];

describe('connector platform registry', () => {
  it('covers exactly the four Phase 2 platforms with their channels', () => {
    expect([...CONNECTOR_PLATFORMS].sort()).toEqual([
      'ga4',
      'google_ads',
      'meta_ads',
      'search_console',
    ]);
    expect(CONNECTOR_CHANNELS).toEqual({
      ga4: 'ga4',
      google_ads: 'google_ads',
      meta_ads: 'meta_ads',
      search_console: 'seo',
    });
  });

  it('documents the OAuth scopes each owner app will need in Phase 2', () => {
    expect(GA4_REQUIRED_SCOPES).toContain(
      'https://www.googleapis.com/auth/analytics.readonly',
    );
    expect(GOOGLE_ADS_REQUIRED_SCOPES).toContain(
      'https://www.googleapis.com/auth/adwords',
    );
    expect(META_ADS_REQUIRED_SCOPES).toContain('ads_read');
    expect(SEARCH_CONSOLE_REQUIRED_SCOPES).toContain(
      'https://www.googleapis.com/auth/webmasters.readonly',
    );
  });
});

describe.each(ADAPTER_CASES)(
  'stub adapter: $platform',
  ({ platform, channel, displayName, create }) => {
    let tdb: TestDb;
    let store: OAuthTokenStore;
    let adapter: ConnectorAdapter;

    beforeEach(() => {
      tdb = createTestDb();
      seedWorkspace(tdb.db, { id: WORKSPACE, isDemo: 0 });
      store = new OAuthTokenStore(tdb.db, {
        encryptionKey: randomBytes(32),
      });
      adapter = create(store);
    });

    afterEach(() => {
      tdb.cleanup();
    });

    it('exposes its platform, channel, and display name', () => {
      expect(adapter.platform).toBe(platform);
      expect(adapter.channel).toBe(channel);
      expect(adapter.displayName).toBe(displayName);
    });

    it('reports not-configured when no credentials are stored', async () => {
      const status = await adapter.testConnection({ workspaceId: WORKSPACE });
      expect(status.connected).toBe(false);
      expect(status.status).toBe('phase_2_not_configured');
      expect(status.platform).toBe(platform);
      if (status.connected === false) {
        expect(status.detail).toContain('No');
        expect(status.detail).toContain(displayName);
      }
    });

    it('still reports not-configured when credentials are stored but unverified', async () => {
      store.storeTokens(WORKSPACE, platform, {
        access_token: 'tok_test_only',
      });
      const status = await adapter.testConnection({ workspaceId: WORKSPACE });
      expect(status.connected).toBe(false);
      expect(status.status).toBe('phase_2_not_configured');
      if (status.connected === false) {
        expect(status.detail).toContain('not implemented in Phase 1');
        expect(status.detail).toContain('no API call was made');
      }
    });

    it('refuses to fetch metrics with an explicit not-configured error', async () => {
      const failure = await adapter
        .fetchDailyMetrics({
          workspaceId: WORKSPACE,
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(ConnectorNotConfiguredError);
      if (failure instanceof ConnectorNotConfiguredError) {
        expect(failure.status).toBe('phase_2_not_configured');
        expect(failure.platform).toBe(platform);
        expect(failure.message).toContain('phase_2_not_configured');
      }
    });

    it('refuses to fetch even when credentials are stored', async () => {
      store.storeTokens(WORKSPACE, platform, {
        access_token: 'tok_test_only',
      });
      await expect(
        adapter.fetchDailyMetrics({
          workspaceId: WORKSPACE,
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toBeInstanceOf(ConnectorNotConfiguredError);
    });

    it('rejects invalid date ranges before the not-configured error', async () => {
      await expect(
        adapter.fetchDailyMetrics({
          workspaceId: WORKSPACE,
          startDate: '2026-13-40',
          endDate: '2026-10-31',
        }),
      ).rejects.toThrowError();
      await expect(
        adapter.fetchDailyMetrics({
          workspaceId: WORKSPACE,
          startDate: '2026-10-31',
          endDate: '2026-10-01',
        }),
      ).rejects.toThrowError();
    });

    it('rejects an empty workspace id', async () => {
      await expect(
        adapter.testConnection({ workspaceId: '' }),
      ).rejects.toThrowError();
      await expect(
        adapter.fetchDailyMetrics({
          workspaceId: '',
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toThrowError();
    });
  },
);
