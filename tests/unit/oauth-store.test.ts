/**
 * OAuth token store tests (P11 acceptance criteria, plan section 8).
 *
 * All key material is generated per test run with node:crypto — no real
 * OAuth credentials, tokens, or keys appear anywhere in this file.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decryptOAuthPayload,
  encryptOAuthPayload,
  OAUTH_ENCRYPTION_KEY_ENV_VAR,
  OAuthEncryptionKeyInvalidError,
  OAuthEncryptionKeyMissingError,
  OAuthPayloadMalformedError,
  OAuthTokenStore,
  resolveOAuthEncryptionKey,
} from '@dmad/core';
import { createTestDb, seedWorkspace, type TestDb } from '@dmad/test-utils';

const WORKSPACE_A = 'ws_oauth_a';
const WORKSPACE_B = 'ws_oauth_b';

function makeKey(): Buffer {
  return randomBytes(32);
}

function makeKeyHex(): string {
  return randomBytes(32).toString('hex');
}

describe('resolveOAuthEncryptionKey', () => {
  it('returns 32 bytes for a 64-char hex key', () => {
    const key = resolveOAuthEncryptionKey({
      [OAUTH_ENCRYPTION_KEY_ENV_VAR]: makeKeyHex(),
    } as NodeJS.ProcessEnv);
    expect(key).toBeInstanceOf(Buffer);
    expect(key.length).toBe(32);
  });

  it('throws a missing-key error when the variable is unset or empty', () => {
    expect(() => resolveOAuthEncryptionKey({} as NodeJS.ProcessEnv)).toThrowError(
      OAuthEncryptionKeyMissingError,
    );
    expect(() =>
      resolveOAuthEncryptionKey({
        [OAUTH_ENCRYPTION_KEY_ENV_VAR]: '',
      } as NodeJS.ProcessEnv),
    ).toThrowError(OAuthEncryptionKeyMissingError);
  });

  it('throws an invalid-key error for non-hex, short, or over-long values', () => {
    expect(() =>
      resolveOAuthEncryptionKey({
        [OAUTH_ENCRYPTION_KEY_ENV_VAR]: 'not-a-key',
      } as NodeJS.ProcessEnv),
    ).toThrowError(OAuthEncryptionKeyInvalidError);
    expect(() =>
      resolveOAuthEncryptionKey({
        [OAUTH_ENCRYPTION_KEY_ENV_VAR]: 'ab'.repeat(31),
      } as NodeJS.ProcessEnv),
    ).toThrowError(OAuthEncryptionKeyInvalidError);
    expect(() =>
      resolveOAuthEncryptionKey({
        [OAUTH_ENCRYPTION_KEY_ENV_VAR]: 'g'.repeat(64),
      } as NodeJS.ProcessEnv),
    ).toThrowError(OAuthEncryptionKeyInvalidError);
  });
});

describe('encryptOAuthPayload / decryptOAuthPayload', () => {
  it('round-trips plaintext exactly', () => {
    const key = makeKey();
    const plaintext = JSON.stringify({
      access_token: 'tok_123',
      refresh_token: 'refresh_456',
    });
    expect(decryptOAuthPayload(encryptOAuthPayload(plaintext, key), key)).toBe(
      plaintext,
    );
  });

  it('never produces the same blob twice for the same plaintext', () => {
    const key = makeKey();
    const first = encryptOAuthPayload('same plaintext', key);
    const second = encryptOAuthPayload('same plaintext', key);
    expect(first).not.toBe(second);
    expect(decryptOAuthPayload(first, key)).toBe('same plaintext');
    expect(decryptOAuthPayload(second, key)).toBe('same plaintext');
  });

  it('throws the GCM authentication error with the wrong master key', () => {
    const blob = encryptOAuthPayload('secret payload', makeKey());
    expect(() => decryptOAuthPayload(blob, makeKey())).toThrowError(
      /unable to authenticate data/i,
    );
  });

  it('throws the GCM authentication error when the ciphertext is tampered with', () => {
    const key = makeKey();
    const blob = encryptOAuthPayload('x'.repeat(64), key);
    const parts = blob.split('.');
    const ciphertext = parts[3] as string;
    const flipped =
      ciphertext.slice(0, 5) +
      (ciphertext[5] === 'A' ? 'B' : 'A') +
      ciphertext.slice(6);
    const tampered = [parts[0], parts[1], parts[2], flipped].join('.');
    expect(() => decryptOAuthPayload(tampered, key)).toThrowError(
      /unable to authenticate data/i,
    );
  });

  it('throws a malformed-payload error for structurally bad blobs', () => {
    const key = makeKey();
    const valid = encryptOAuthPayload('payload', key);
    const parts = valid.split('.');
    expect(() => decryptOAuthPayload('', key)).toThrowError(
      OAuthPayloadMalformedError,
    );
    expect(() => decryptOAuthPayload('oa1.only.two', key)).toThrowError(
      OAuthPayloadMalformedError,
    );
    expect(() =>
      decryptOAuthPayload(
        ['oa2', parts[1], parts[2], parts[3]].join('.'),
        key,
      ),
    ).toThrowError(OAuthPayloadMalformedError);
    // IV segment decodes to 3 bytes instead of 12.
    expect(() =>
      decryptOAuthPayload(
        ['oa1', 'AAAA', parts[2], parts[3]].join('.'),
        key,
      ),
    ).toThrowError(OAuthPayloadMalformedError);
    // Empty ciphertext segment.
    expect(() =>
      decryptOAuthPayload(['oa1', parts[1], parts[2], ''].join('.'), key),
    ).toThrowError(OAuthPayloadMalformedError);
  });

  it('rejects keys that are not 32 bytes', () => {
    const shortKey = randomBytes(16);
    expect(() => encryptOAuthPayload('x', shortKey)).toThrowError(
      OAuthEncryptionKeyInvalidError,
    );
    expect(() =>
      decryptOAuthPayload(encryptOAuthPayload('x', makeKey()), shortKey),
    ).toThrowError(OAuthEncryptionKeyInvalidError);
  });
});

describe('OAuthTokenStore', () => {
  let tdb: TestDb;
  let key: Buffer;
  let store: OAuthTokenStore;

  beforeEach(() => {
    tdb = createTestDb();
    seedWorkspace(tdb.db, { id: WORKSPACE_A, isDemo: 0 });
    seedWorkspace(tdb.db, { id: WORKSPACE_B, isDemo: 0 });
    key = makeKey();
    store = new OAuthTokenStore(tdb.db, { encryptionKey: key });
  });

  afterEach(() => {
    tdb.cleanup();
  });

  function findSourceRow(workspaceId: string) {
    return tdb.db.$client
      .prepare(
        "SELECT channel, source_type AS sourceType, status, encrypted_credentials AS encryptedCredentials, last_synced_at AS lastSyncedAt FROM data_sources WHERE workspace_id = ? AND source_type = 'oauth_api'",
      )
      .get(workspaceId) as
      | {
          channel: string;
          sourceType: string;
          status: string | null;
          encryptedCredentials: string | null;
          lastSyncedAt: string | null;
        }
      | undefined;
  }

  it('stores and retrieves a token payload exactly', () => {
    const payload = {
      access_token: 'tok_access',
      refresh_token: 'tok_refresh',
      token_type: 'Bearer',
      scope: 'https://www.googleapis.com/auth/analytics.readonly',
      expires_at: '2027-01-01T00:00:00.000Z',
    };
    store.storeTokens(WORKSPACE_A, 'ga4', payload);
    expect(store.getTokens(WORKSPACE_A, 'ga4')).toEqual(payload);
    expect(store.hasCredentials(WORKSPACE_A, 'ga4')).toBe(true);
  });

  it('returns null and reports no credentials when nothing is stored', () => {
    expect(store.getTokens(WORKSPACE_A, 'ga4')).toBeNull();
    expect(store.hasCredentials(WORKSPACE_A, 'ga4')).toBe(false);
    expect(store.revokeTokens(WORKSPACE_A, 'ga4')).toBe(false);
  });

  it('keeps workspaces and platforms isolated', () => {
    store.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok_a_ga4' });
    expect(store.getTokens(WORKSPACE_B, 'ga4')).toBeNull();
    expect(store.hasCredentials(WORKSPACE_B, 'ga4')).toBe(false);
    expect(store.getTokens(WORKSPACE_A, 'meta_ads')).toBeNull();
    expect(store.hasCredentials(WORKSPACE_A, 'meta_ads')).toBe(false);
  });

  it('overwrites stored tokens on a second store', () => {
    store.storeTokens(WORKSPACE_A, 'meta_ads', { access_token: 'first' });
    store.storeTokens(WORKSPACE_A, 'meta_ads', {
      access_token: 'second',
      refresh_token: 'refresh_2',
    });
    expect(store.getTokens(WORKSPACE_A, 'meta_ads')).toEqual({
      access_token: 'second',
      refresh_token: 'refresh_2',
    });
  });

  it('revokes credential material but keeps the row', () => {
    store.storeTokens(WORKSPACE_A, 'google_ads', { access_token: 'tok' });
    expect(store.revokeTokens(WORKSPACE_A, 'google_ads')).toBe(true);
    expect(store.getTokens(WORKSPACE_A, 'google_ads')).toBeNull();
    expect(store.hasCredentials(WORKSPACE_A, 'google_ads')).toBe(false);
    const row = findSourceRow(WORKSPACE_A);
    expect(row).toBeDefined();
    expect(row?.encryptedCredentials).toBeNull();
    expect(row?.status).toBe('disconnected');
    expect(store.revokeTokens(WORKSPACE_A, 'google_ads')).toBe(false);
  });

  it('stores the row as disconnected with no sync timestamp (R22)', () => {
    store.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok' });
    const row = findSourceRow(WORKSPACE_A);
    expect(row).toBeDefined();
    expect(row?.channel).toBe('ga4');
    expect(row?.sourceType).toBe('oauth_api');
    expect(row?.status).toBe('disconnected');
    expect(row?.lastSyncedAt).toBeNull();
    expect(row?.encryptedCredentials).toMatch(/^oa1\./);
    expect(row?.encryptedCredentials).not.toContain('tok');
  });

  it('maps the Search Console platform to the seo channel', () => {
    store.storeTokens(WORKSPACE_A, 'search_console', { access_token: 'tok' });
    const row = findSourceRow(WORKSPACE_A);
    expect(row?.channel).toBe('seo');
  });

  it('fails loudly when a different master key reads stored tokens', () => {
    store.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok' });
    const otherStore = new OAuthTokenStore(tdb.db, {
      encryptionKey: makeKey(),
    });
    expect(() => otherStore.getTokens(WORKSPACE_A, 'ga4')).toThrowError(
      /unable to authenticate data/i,
    );
    // Existence checks never decrypt, so they still answer truthfully.
    expect(otherStore.hasCredentials(WORKSPACE_A, 'ga4')).toBe(true);
  });

  it('rejects token payloads without an access token', () => {
    expect(() =>
      store.storeTokens(WORKSPACE_A, 'ga4', { access_token: '' }),
    ).toThrowError();
  });

  it('throws a malformed-payload error when decrypted JSON is invalid', () => {
    store.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok' });
    const blob = encryptOAuthPayload('this is not json', key);
    tdb.db.$client
      .prepare(
        "UPDATE data_sources SET encrypted_credentials = ? WHERE workspace_id = ? AND source_type = 'oauth_api'",
      )
      .run(blob, WORKSPACE_A);
    expect(() => store.getTokens(WORKSPACE_A, 'ga4')).toThrowError(
      OAuthPayloadMalformedError,
    );
  });

  it('resolves the master key from the environment when no explicit key is given', () => {
    const previous = process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
    process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR] = makeKeyHex();
    try {
      const envStore = new OAuthTokenStore(tdb.db);
      envStore.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok_env' });
      expect(envStore.getTokens(WORKSPACE_A, 'ga4')).toEqual({
        access_token: 'tok_env',
      });
    } finally {
      if (previous === undefined) {
        delete process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
      } else {
        process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR] = previous;
      }
    }
  });

  it('throws a clear error when no key is configured anywhere', () => {
    const previous = process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
    delete process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
    try {
      const envStore = new OAuthTokenStore(tdb.db);
      expect(() =>
        envStore.storeTokens(WORKSPACE_A, 'ga4', { access_token: 'tok' }),
      ).toThrowError(OAuthEncryptionKeyMissingError);
    } finally {
      if (previous === undefined) {
        delete process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
      } else {
        process.env[OAUTH_ENCRYPTION_KEY_ENV_VAR] = previous;
      }
    }
  });
});
