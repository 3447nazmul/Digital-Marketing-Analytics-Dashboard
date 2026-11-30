/**
 * Google Ads connector stub (Phase 2 scaffold, P11).
 *
 * Phase 2 will pull daily Google Ads API campaign metrics (spend,
 * conversions, cost per qualified conversion) using the owner's own
 * Google Cloud OAuth app and developer token. This stub implements
 * the shared ConnectorAdapter contract and always reports
 * phase_2_not_configured without making any network call.
 */
import type { ConnectorAdapter } from './types';
import { BaseStubAdapter } from './types';
import type { OAuthTokenStore } from './oauth-store';

export const GOOGLE_ADS_DISPLAY_NAME = 'Google Ads';

/**
 * OAuth scopes the owner's own Google Cloud app must request in
 * Phase 2. Documented here only; nothing requests them yet. A
 * developer token (separate approval) is also required by Google.
 */
export const GOOGLE_ADS_REQUIRED_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/adwords',
];

export class GoogleAdsConnectorAdapter extends BaseStubAdapter {
  constructor(store: OAuthTokenStore) {
    super('google_ads', GOOGLE_ADS_DISPLAY_NAME, store);
  }
}

export function createGoogleAdsAdapter(
  store: OAuthTokenStore,
): ConnectorAdapter {
  return new GoogleAdsConnectorAdapter(store);
}
