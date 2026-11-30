/**
 * Webhook secret crypto tests (integration item A): the AES-256-GCM
 * blob format owned by @dmad/core, shared by the P7 API layer and the
 * P9 worker. No network, no database — pure encrypt/decrypt/key
 * resolution.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  WEBHOOK_ENCRYPTION_KEY_ENV_VAR,
  WEBHOOK_SECRET_BLOB_PREFIX,
  WebhookEncryptionKeyInvalidError,
  WebhookEncryptionKeyMissingError,
  WebhookSecretMalformedError,
  createWebhookSecretResolver,
  decryptWebhookSecret,
  encryptWebhookSecret,
  resolveWebhookEncryptionKey,
} from '@dmad/core';

const KEY_HEX = '0123456789abcdef'.repeat(4);
const OTHER_KEY_HEX = 'fedcba9876543210'.repeat(4);

describe('webhook secret crypto', () => {
  let savedKey: string | undefined;

  beforeEach(() => {
    savedKey = process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR];
    process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR] = KEY_HEX;
  });

  afterEach(() => {
    if (savedKey === undefined) {
      delete process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR];
    } else {
      process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR] = savedKey;
    }
  });

  it('round-trips a secret through encrypt/decrypt', () => {
    const key = resolveWebhookEncryptionKey();
    const blob = encryptWebhookSecret('whsec_live_123', key);
    expect(blob.startsWith(`${WEBHOOK_SECRET_BLOB_PREFIX}.`)).toBe(true);
    expect(blob).not.toContain('whsec_live_123');
    expect(decryptWebhookSecret(blob, key)).toBe('whsec_live_123');
  });

  it('produces a different blob on every encrypt (random IV)', () => {
    const key = resolveWebhookEncryptionKey();
    const a = encryptWebhookSecret('same-secret', key);
    const b = encryptWebhookSecret('same-secret', key);
    expect(a).not.toBe(b);
    expect(decryptWebhookSecret(a, key)).toBe('same-secret');
    expect(decryptWebhookSecret(b, key)).toBe('same-secret');
  });

  it('rejects decryption with the wrong key', () => {
    const key = resolveWebhookEncryptionKey();
    const blob = encryptWebhookSecret('whsec_live_123', key);
    const wrongKey = resolveWebhookEncryptionKey(OTHER_KEY_HEX);
    expect(() => decryptWebhookSecret(blob, wrongKey)).toThrow();
  });

  it('rejects a tampered ciphertext part', () => {
    const key = resolveWebhookEncryptionKey();
    const blob = encryptWebhookSecret('whsec_live_123', key);
    const parts = blob.split('.');
    const ct = parts[3] ?? '';
    const flipped = `${ct.slice(0, -1)}${ct.endsWith('A') ? 'B' : 'A'}`;
    expect(() =>
      decryptWebhookSecret(`${parts[0]}.${parts[1]}.${parts[2]}.${flipped}`, key),
    ).toThrow();
  });

  it('rejects malformed blobs', () => {
    const key = resolveWebhookEncryptionKey();
    expect(() => decryptWebhookSecret('not-a-blob', key)).toThrow(
      WebhookSecretMalformedError,
    );
    expect(() => decryptWebhookSecret('oa1.a.b.c', key)).toThrow(
      WebhookSecretMalformedError,
    );
    expect(() => decryptWebhookSecret('wh1.short.tag.ct', key)).toThrow(
      WebhookSecretMalformedError,
    );
  });

  it('resolves the key from the environment and rejects bad keys', () => {
    expect(resolveWebhookEncryptionKey()).toEqual(
      Buffer.from(KEY_HEX, 'hex'),
    );
    expect(resolveWebhookEncryptionKey(OTHER_KEY_HEX)).toEqual(
      Buffer.from(OTHER_KEY_HEX, 'hex'),
    );
    delete process.env[WEBHOOK_ENCRYPTION_KEY_ENV_VAR];
    expect(() => resolveWebhookEncryptionKey()).toThrow(
      WebhookEncryptionKeyMissingError,
    );
    expect(() => resolveWebhookEncryptionKey('tooshort')).toThrow(
      WebhookEncryptionKeyInvalidError,
    );
    expect(() => resolveWebhookEncryptionKey('zz'.repeat(32))).toThrow(
      WebhookEncryptionKeyInvalidError,
    );
  });

  it('resolver decrypts stored blobs and passes empty secrets through', () => {
    const resolver = createWebhookSecretResolver();
    const key = resolveWebhookEncryptionKey();
    const blob = encryptWebhookSecret('whsec_live_123', key);
    expect(resolver({ secretEncrypted: blob })).toBe('whsec_live_123');
    expect(resolver({ secretEncrypted: null })).toBe('');
    expect(resolver({ secretEncrypted: '' })).toBe('');
  });

  it('resolver accepts an explicit key instead of the environment', () => {
    const explicit = resolveWebhookEncryptionKey(OTHER_KEY_HEX);
    const blob = encryptWebhookSecret('whsec_other', explicit);
    const resolver = createWebhookSecretResolver(explicit);
    expect(resolver({ secretEncrypted: blob })).toBe('whsec_other');
  });
});
