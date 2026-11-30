/**
 * Webhook signing-secret encryption.
 *
 * P4 stores webhook secrets verbatim in webhook_subscriptions
 * (known limitation, P4 decision 8) and P11 owns AES-256-GCM
 * credential encryption for OAuth tokens. This module closes the
 * webhook half: secrets are encrypted with the SAME algorithm P11
 * uses (AES-256-GCM, 12-byte random IV, auth tag, base64url parts)
 * but under a SEPARATE key (WEBHOOK_ENCRYPTION_KEY) and a distinct
 * `wh1.` blob prefix, so a webhook blob can never be mistaken for an
 * OAuth token blob and the two keys can rotate independently.
 *
 * This lives in @dmad/core (not apps/web) because the P9 worker is a
 * webhook emitter too: the worker resolves the SAME key and decrypts
 * through the SAME resolver before HMAC signing. apps/web's
 * lib/secrets.ts re-exports this module so the API layer keeps its
 * existing imports. The SecretResolver returned by
 * createWebhookSecretResolver() is the hook P4's emitWebhookEvent
 * accepts: any caller that emits webhooks MUST pass it, because
 * emitWebhookEvent's default path uses the stored value verbatim as
 * the HMAC secret.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SecretResolver } from './events';

export const WEBHOOK_ENCRYPTION_KEY_ENV_VAR = 'WEBHOOK_ENCRYPTION_KEY';
export const WEBHOOK_SECRET_BLOB_PREFIX = 'wh1';

export class WebhookEncryptionKeyMissingError extends Error {
  constructor() {
    super(
      `${WEBHOOK_ENCRYPTION_KEY_ENV_VAR} is not set: webhook secrets cannot be encrypted. ` +
        'Set a 64-hex-character (32-byte) key in the environment.',
    );
    this.name = 'WebhookEncryptionKeyMissingError';
  }
}

export class WebhookEncryptionKeyInvalidError extends Error {
  constructor() {
    super(
      `${WEBHOOK_ENCRYPTION_KEY_ENV_VAR} must be exactly 64 hexadecimal characters (32 bytes).`,
    );
    this.name = 'WebhookEncryptionKeyInvalidError';
  }
}

export class WebhookSecretMalformedError extends Error {
  constructor() {
    super('Stored webhook secret is not a valid encrypted blob.');
    this.name = 'WebhookSecretMalformedError';
  }
}

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

/**
 * Resolve the 32-byte webhook encryption key. An explicit key (tests)
 * wins over the environment variable. Missing/invalid keys throw
 * dedicated errors — never a silent fallback.
 */
export function resolveWebhookEncryptionKey(explicit?: string): Buffer {
  const raw = explicit ?? process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR];
  if (raw === undefined || raw === '') {
    throw new WebhookEncryptionKeyMissingError();
  }
  if (!HEX_64_RE.test(raw)) {
    throw new WebhookEncryptionKeyInvalidError();
  }
  return Buffer.from(raw, 'hex');
}

/** Encrypt a plaintext webhook secret. Output: `wh1.<iv>.<tag>.<ciphertext>` (base64url parts). */
export function encryptWebhookSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const part = (buffer: Buffer): string =>
    buffer.toString('base64url');
  return `${WEBHOOK_SECRET_BLOB_PREFIX}.${part(iv)}.${part(tag)}.${part(ciphertext)}`;
}

/**
 * Decrypt a webhook secret blob. Malformed blobs throw
 * WebhookSecretMalformedError; wrong-key/tampered blobs throw the raw
 * GCM authentication error from Node (message wording is
 * runtime-dependent — callers must not match on it).
 */
export function decryptWebhookSecret(blob: string, key: Buffer): string {
  const parts = blob.split('.');
  if (parts.length !== 4 || parts[0] !== WEBHOOK_SECRET_BLOB_PREFIX) {
    throw new WebhookSecretMalformedError();
  }
  const [, ivPart, tagPart, ctPart] = parts as [string, string, string, string];
  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(ivPart, 'base64url');
    tag = Buffer.from(tagPart, 'base64url');
    ciphertext = Buffer.from(ctPart, 'base64url');
  } catch {
    throw new WebhookSecretMalformedError();
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw new WebhookSecretMalformedError();
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Build the SecretResolver P4's emitWebhookEvent accepts, bound to a
 * key. Rows without stored secret material resolve to an empty string
 * (P4's default behaviour for secret-less subscriptions).
 */
export function createWebhookSecretResolver(key?: Buffer): SecretResolver {
  const resolvedKey = key ?? resolveWebhookEncryptionKey();
  return (subscription) => {
    if (
      subscription.secretEncrypted === null ||
      subscription.secretEncrypted === ''
    ) {
      return '';
    }
    return decryptWebhookSecret(subscription.secretEncrypted, resolvedKey);
  };
}
