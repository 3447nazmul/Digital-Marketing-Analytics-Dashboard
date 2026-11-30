/**
 * Google Analytics 4 connector stub (Phase 2 scaffold, P11).
 *
 * Phase 2 will pull daily GA4 Data API metrics (key events, sessions)
 * using the owner's own Google Cloud OAuth app. This stub implements
 * the shared ConnectorAdapter contract and always reports
 * phase_2_not_configured without making any network call.
 */
import type { ConnectorAdapter } from './types';
import { BaseStubAdapter } from './types';
import type { OAuthTokenStore } from './oauth-store';

export const GA4_DISPLAY_NAME = 'Google Analytics 4';

/**
 * OAuth scopes the owner's own Google Cloud app must request in
 * Phase 2. Documented here only; nothing requests them yet.
 */
export const GA4_REQUIRED_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/analytics.readonly',
];

export class Ga4ConnectorAdapter extends BaseStubAdapter {
  constructor(store: OAuthTokenStore) {
    super('ga4', GA4_DISPLAY_NAME, store);
  }
}

export function createGa4Adapter(store: OAuthTokenStore): ConnectorAdapter {
  return new Ga4ConnectorAdapter(store);
}
