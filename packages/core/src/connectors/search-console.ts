/**
 * Google Search Console connector stub (Phase 2 scaffold, P11).
 *
 * Phase 2 will pull daily Search Console search-analytics rows
 * (non-brand organic clicks, average position) using the owner's own
 * Google Cloud OAuth app. The data feeds the SEO channel, so this
 * adapter's channel is 'seo' (see CONNECTOR_CHANNELS). This stub
 * implements the shared ConnectorAdapter contract and always reports
 * phase_2_not_configured without making any network call.
 */
import type { ConnectorAdapter } from './types';
import { BaseStubAdapter } from './types';
import type { OAuthTokenStore } from './oauth-store';

export const SEARCH_CONSOLE_DISPLAY_NAME = 'Google Search Console';

/**
 * OAuth scopes the owner's own Google Cloud app must request in
 * Phase 2. Documented here only; nothing requests them yet.
 */
export const SEARCH_CONSOLE_REQUIRED_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/webmasters.readonly',
];

export class SearchConsoleConnectorAdapter extends BaseStubAdapter {
  constructor(store: OAuthTokenStore) {
    super('search_console', SEARCH_CONSOLE_DISPLAY_NAME, store);
  }
}

export function createSearchConsoleAdapter(
  store: OAuthTokenStore,
): ConnectorAdapter {
  return new SearchConsoleConnectorAdapter(store);
}
