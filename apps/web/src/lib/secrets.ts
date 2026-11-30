/**
 * Webhook signing-secret encryption (API layer facade).
 *
 * The crypto itself lives in @dmad/core
 * (packages/core/src/webhooks/secrets.ts) because the P9 worker is a
 * webhook emitter too and must decrypt through the SAME code and the
 * SAME key. This module re-exports the core implementation under the
 * names the API layer already imports, so no handler changes. The
 * `wh1.` blob format, the WEBHOOK_ENCRYPTION_KEY, and the error
 * classes are identical to the original P7 implementation — only the
 * file that owns the code moved.
 *
 * The SecretResolver returned by createSecretResolver() is the hook
 * P4's emitWebhookEvent accepts: any caller that emits webhooks
 * MUST pass it, because emitWebhookEvent's default path uses the
 * stored value verbatim as the HMAC secret.
 */
export {
  WEBHOOK_ENCRYPTION_KEY_ENV_VAR,
  WEBHOOK_SECRET_BLOB_PREFIX,
  WebhookEncryptionKeyInvalidError,
  WebhookEncryptionKeyMissingError,
  WebhookSecretMalformedError,
  createWebhookSecretResolver as createSecretResolver,
  decryptWebhookSecret,
  encryptWebhookSecret,
  resolveWebhookEncryptionKey,
} from '@dmad/core';
