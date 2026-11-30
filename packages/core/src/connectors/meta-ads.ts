/**
 * Meta Ads connector stub (Phase 2 scaffold, P11).
 *
 * Phase 2 will pull daily Meta Marketing API campaign insights
 * (spend, results, cost per result, frequency) using the owner's own
 * Meta app. This stub implements the shared ConnectorAdapter
 * contract and always reports phase_2_not_configured without making
 * any network call.
 */
import type { ConnectorAdapter } from './types';
import { BaseStubAdapter } from './types';
import type { OAuthTokenStore } from './oauth-store';

export const META_ADS_DISPLAY_NAME = 'Meta Ads';

/**
 * Permissions the owner's own Meta app must request in Phase 2.
 * Documented here only; nothing requests them yet.
 */
export const META_ADS_REQUIRED_SCOPES: readonly string[] = [
  'ads_read',
  'business_management',
];

export class MetaAdsConnectorAdapter extends BaseStubAdapter {
  constructor(store: OAuthTokenStore) {
    super('meta_ads', META_ADS_DISPLAY_NAME, store);
  }
}

export function createMetaAdsAdapter(
  store: OAuthTokenStore,
): ConnectorAdapter {
  return new MetaAdsConnectorAdapter(store);
}
