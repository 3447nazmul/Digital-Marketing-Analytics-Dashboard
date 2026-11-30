/**
 * Encrypted local OAuth token storage (plan sections 3 and 4, P11, R12).
 *
 * Phase 2 live connectors use the owner's OWN OAuth apps (OpenADS /
 * BYO-OAuth pattern). Tokens are stored in the local SQLite database
 * (data_sources.encrypted_credentials), encrypted with AES-256-GCM
 * under a master key that lives only in the environment
 * (OAUTH_ENCRYPTION_KEY) — never in code, never in the repository, and
 * never in a shared broker or third-party warehouse.
 *
 * Honesty rules for this module:
 * - A stored credential row is never reported as a live connection:
 *   its status stays 'disconnected' until a real Phase 2 API call
 *   verifies it (R22).
 * - Decryption with the wrong master key fails loudly with the
 *   underlying GCM authentication error; garbage is never returned as
 *   if it were a token. (The exact wording varies by Node/OpenSSL
 *   version: "Unable to authenticate data" on some runtimes,
 *   "Unsupported state or unable to authenticate data" on others.)
 * - No real OAuth credentials, tokens, or keys appear in tests: every
 *   test generates its own random key material.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase } from '../db/client';
import { dataSources } from '../db/schema';
import { ensureDataSource, runInTransaction } from '../ingestion/audit';
import { idSchema } from '../schemas/shared';
import { CONNECTOR_CHANNELS, type ConnectorPlatform } from './types';

/** Environment variable holding the 32-byte hex master key. */
export const OAUTH_ENCRYPTION_KEY_ENV_VAR = 'OAUTH_ENCRYPTION_KEY';

/** Payload format version prefix for encrypted blobs. */
const OAUTH_PAYLOAD_VERSION = 'oa1';

/** AES-256-GCM nonce length in bytes (96-bit, the NIST recommendation). */
const GCM_IV_BYTES = 12;

/** AES-256-GCM authentication tag length in bytes. */
const GCM_TAG_BYTES = 16;

/** Master key length in bytes (256 bits). */
const MASTER_KEY_BYTES = 32;

/** Thrown when OAUTH_ENCRYPTION_KEY is unset or empty. */
export class OAuthEncryptionKeyMissingError extends Error {
  constructor() {
    super(
      `${OAUTH_ENCRYPTION_KEY_ENV_VAR} is not set. Set it to a 64-character hex string ` +
        '(32 random bytes) in the environment; it is required only for Phase 2 live ' +
        'connectors. Never commit the key.',
    );
    this.name = 'OAuthEncryptionKeyMissingError';
  }
}

/** Thrown when a master key is present but not a 32-byte hex string. */
export class OAuthEncryptionKeyInvalidError extends Error {
  constructor(detail: string) {
    super(`Invalid OAuth encryption key: ${detail}`);
    this.name = 'OAuthEncryptionKeyInvalidError';
  }
}

/** Thrown when a stored blob is structurally malformed (not a crypto failure). */
export class OAuthPayloadMalformedError extends Error {
  constructor(detail: string) {
    super(`Stored OAuth payload is malformed: ${detail}`);
    this.name = 'OAuthPayloadMalformedError';
  }
}

/**
 * Resolve the 32-byte master key from the environment. The default
 * source is process.env; tests may pass an explicit env record.
 */
export function resolveOAuthEncryptionKey(
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  const raw = env[OAUTH_ENCRYPTION_KEY_ENV_VAR];
  if (raw === undefined || raw === '') {
    throw new OAuthEncryptionKeyMissingError();
  }
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new OAuthEncryptionKeyInvalidError(
      `${OAUTH_ENCRYPTION_KEY_ENV_VAR} must be a 64-character hex string ` +
        '(32 random bytes). Generate one with: ' +
        `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`,
    );
  }
  return Buffer.from(raw, 'hex');
}

/** Validate that a caller-supplied key buffer is a 32-byte master key. */
function assertMasterKey(key: Buffer): void {
  if (key.length !== MASTER_KEY_BYTES) {
    throw new OAuthEncryptionKeyInvalidError(
      `expected a ${MASTER_KEY_BYTES}-byte key, got ${key.length} bytes`,
    );
  }
}

/**
 * Encrypt plaintext with AES-256-GCM under `key`. Output format:
 * `oa1.<iv base64url>.<auth tag base64url>.<ciphertext base64url>`.
 * A fresh random IV is generated per call, so two encryptions of the
 * same plaintext never produce the same blob.
 */
export function encryptOAuthPayload(plaintext: string, key: Buffer): string {
  assertMasterKey(key);
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    OAUTH_PAYLOAD_VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/**
 * Decrypt a blob produced by encryptOAuthPayload. A structurally
 * malformed blob throws OAuthPayloadMalformedError. A well-formed blob
 * decrypted with the wrong key — or tampered with in any way — throws
 * the underlying GCM authentication error from node:crypto; that
 * error is deliberately left unwrapped so callers can distinguish
 * "wrong key / tampered" from "malformed". Its exact wording varies
 * by Node/OpenSSL version (see the module header).
 */
export function decryptOAuthPayload(blob: string, key: Buffer): string {
  assertMasterKey(key);
  const parts = blob.split('.');
  const version = parts[0];
  const ivText = parts[1];
  const tagText = parts[2];
  const ciphertextText = parts[3];
  if (
    parts.length !== 4 ||
    version !== OAUTH_PAYLOAD_VERSION ||
    ivText === undefined ||
    tagText === undefined ||
    ciphertextText === undefined
  ) {
    throw new OAuthPayloadMalformedError(
      'expected oa1.<iv>.<auth tag>.<ciphertext>; re-connect the platform to store fresh credentials',
    );
  }
  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (
    iv.length !== GCM_IV_BYTES ||
    tag.length !== GCM_TAG_BYTES ||
    ciphertext.length === 0
  ) {
    throw new OAuthPayloadMalformedError(
      'iv, auth tag, or ciphertext has an unexpected length; re-connect the platform to store fresh credentials',
    );
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Stored OAuth token payload, in the snake_case wire shape OAuth
 * providers return. Only the fields the dashboard needs are kept;
 * unknown provider fields are stripped on parse. `expires_at` is an
 * ISO-8601 timestamp; callers convert a provider's `expires_in`
 * seconds before storing.
 */
export const oAuthTokenPayloadSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().min(1).optional(),
  scope: z.string().min(1).optional(),
  expires_at: z.string().min(1).optional(),
});
export type OAuthTokenPayload = z.infer<typeof oAuthTokenPayloadSchema>;

/** Label of the data_sources row holding one platform's OAuth tokens. */
function oauthSourceLabel(platform: ConnectorPlatform): string {
  return `oauth:${platform}`;
}

export interface OAuthTokenStoreOptions {
  /**
   * Explicit 32-byte master key. When omitted, OAUTH_ENCRYPTION_KEY is
   * read from the environment on every operation, so key rotation
   * takes effect without restarting the process.
   */
  encryptionKey?: Buffer;
}

/**
 * Encrypted per-workspace, per-platform OAuth token storage backed by
 * data_sources.encrypted_credentials.
 *
 * - storeTokens encrypts the payload and upserts the platform's row
 *   (source_type 'oauth_api'). The row's status stays 'disconnected':
 *   stored credentials are not a verified live connection (R22).
 * - getTokens returns null when nothing is stored, so callers can
 *   distinguish "not connected" from "stored but undecryptable"
 *   (the latter throws the GCM authentication error).
 * - hasCredentials answers existence only; it never decrypts and
 *   never needs the master key.
 * - revokeTokens wipes the credential material but keeps the row, so
 *   the audit trail of "this platform was once connected" survives.
 */
export class OAuthTokenStore {
  private readonly db: AppDatabase;
  private readonly explicitKey: Buffer | undefined;

  constructor(db: AppDatabase, options: OAuthTokenStoreOptions = {}) {
    this.db = db;
    this.explicitKey = options.encryptionKey;
  }

  private resolveKey(): Buffer {
    if (this.explicitKey !== undefined) {
      assertMasterKey(this.explicitKey);
      return this.explicitKey;
    }
    return resolveOAuthEncryptionKey();
  }

  private findSourceRow(workspaceId: string, platform: ConnectorPlatform) {
    return this.db
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.workspaceId, workspaceId),
          eq(dataSources.channel, CONNECTOR_CHANNELS[platform]),
          eq(dataSources.sourceType, 'oauth_api'),
          eq(dataSources.label, oauthSourceLabel(platform)),
        ),
      )
      .get();
  }

  /** Encrypt and store (or replace) a platform's tokens for a workspace. */
  storeTokens(
    workspaceId: string,
    platform: ConnectorPlatform,
    payload: OAuthTokenPayload,
  ): void {
    const validWorkspaceId = idSchema.parse(workspaceId);
    const validPayload = oAuthTokenPayloadSchema.parse(payload);
    const key = this.resolveKey();
    const blob = encryptOAuthPayload(JSON.stringify(validPayload), key);
    runInTransaction(this.db, () => {
      const sourceId = ensureDataSource(this.db, {
        workspaceId: validWorkspaceId,
        channel: CONNECTOR_CHANNELS[platform],
        sourceType: 'oauth_api',
        label: oauthSourceLabel(platform),
      });
      this.db
        .update(dataSources)
        .set({
          encryptedCredentials: blob,
          status: 'disconnected',
          lastSyncedAt: null,
        })
        .where(eq(dataSources.id, sourceId))
        .run();
    });
  }

  /** Decrypt and return a platform's stored tokens, or null if none. */
  getTokens(
    workspaceId: string,
    platform: ConnectorPlatform,
  ): OAuthTokenPayload | null {
    const validWorkspaceId = idSchema.parse(workspaceId);
    const row = this.findSourceRow(validWorkspaceId, platform);
    if (
      row === undefined ||
      row.encryptedCredentials === null ||
      row.encryptedCredentials === ''
    ) {
      return null;
    }
    const key = this.resolveKey();
    const plaintext = decryptOAuthPayload(row.encryptedCredentials, key);
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext) as unknown;
    } catch {
      throw new OAuthPayloadMalformedError(
        'decrypted payload is not valid JSON; re-connect the platform to store fresh credentials',
      );
    }
    return oAuthTokenPayloadSchema.parse(parsed);
  }

  /** True when credential material is stored (decryption not attempted). */
  hasCredentials(workspaceId: string, platform: ConnectorPlatform): boolean {
    const validWorkspaceId = idSchema.parse(workspaceId);
    const row = this.findSourceRow(validWorkspaceId, platform);
    return (
      row !== undefined &&
      row.encryptedCredentials !== null &&
      row.encryptedCredentials !== ''
    );
  }

  /**
   * Wipe a platform's credential material. Returns true when
   * credential material was present and wiped, false when there was
   * nothing to revoke (no row, or already revoked). The row itself is
   * kept (status 'disconnected') as an audit trace.
   */
  revokeTokens(workspaceId: string, platform: ConnectorPlatform): boolean {
    const validWorkspaceId = idSchema.parse(workspaceId);
    const row = this.findSourceRow(validWorkspaceId, platform);
    if (
      row === undefined ||
      row.encryptedCredentials === null ||
      row.encryptedCredentials === ''
    ) {
      return false;
    }
    this.db
      .update(dataSources)
      .set({
        encryptedCredentials: null,
        status: 'disconnected',
        lastSyncedAt: null,
      })
      .where(eq(dataSources.id, row.id))
      .run();
    return true;
  }
}
