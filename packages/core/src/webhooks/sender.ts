/**
 * Outbound webhook delivery (plan sections 4–5.3).
 *
 * Every payload is signed with HMAC-SHA256 over the exact bytes sent
 * (X-DMAD-Signature header) so receivers can verify authenticity.
 * Delivery retries 3 times on network errors and non-2xx responses
 * (4 attempts total) with exponential backoff. A failed delivery is
 * reported, never thrown, so one dead subscriber cannot break alerting.
 */
import { createHmac } from 'node:crypto';

/** Signature header value for a raw request body. */
export function signPayload(secret: string, body: string): string {
  const hex = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

export interface DeliverWebhookInput {
  url: string;
  /** HMAC signing secret for this subscription. */
  secret: string;
  /** Event name, sent as the X-DMAD-Event header. */
  event: string;
  /** Payload object; serialised to JSON exactly once. */
  payload: unknown;
  /** Per-attempt request timeout in milliseconds. Default 10000. */
  timeoutMs?: number;
  /** Total attempts including the first try. Default 4 (initial + 3 retries). */
  maxAttempts?: number;
  /** Base backoff delay in milliseconds, doubled after each failure. Default 500. */
  baseDelayMs?: number;
  /** Injectable sleep for tests (defaults to a real timer). */
  sleep?: (ms: number) => Promise<void>;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  /** Attempts made (0 when the URL itself was invalid). */
  attempts: number;
  /** Last HTTP status received, when a response arrived. */
  status?: number;
  /** Last failure message, when delivery did not succeed. */
  error?: string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * POST one signed JSON payload. Retries network errors and non-2xx
 * responses with exponential backoff. Never throws for delivery
 * failures; the result reports what happened.
 */
export async function deliverWebhook(
  input: DeliverWebhookInput,
): Promise<WebhookDeliveryResult> {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch (error) {
    return {
      ok: false,
      attempts: 0,
      error: error instanceof Error ? error.message : 'invalid webhook URL',
    };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, attempts: 0, error: `unsupported protocol: ${url.protocol}` };
  }
  const body = JSON.stringify(input.payload);
  const signature = signPayload(input.secret, body);
  const timeoutMs = input.timeoutMs ?? 10000;
  const maxAttempts = Math.max(1, input.maxAttempts ?? 4);
  const baseDelayMs = input.baseDelayMs ?? 500;
  const sleep = input.sleep ?? defaultSleep;

  let lastStatus: number | undefined;
  let lastError: string | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(input.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'DMAD-Webhook/1.0',
          'x-dmad-signature': signature,
          'x-dmad-event': input.event,
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = response.status;
      lastError = undefined;
      if (response.ok) {
        // Drain the body so the connection can be reused; ignore content.
        await response.arrayBuffer().catch(() => undefined);
        return { ok: true, attempts: attempt, status: response.status };
      }
      lastError = `HTTP ${response.status}`;
      await response.arrayBuffer().catch(() => undefined);
    } catch (error) {
      lastStatus = undefined;
      lastError =
        error instanceof Error ? error.message : 'webhook request failed';
    }
    if (attempt < maxAttempts && baseDelayMs > 0) {
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  return {
    ok: false,
    attempts: maxAttempts,
    ...(lastStatus !== undefined ? { status: lastStatus } : {}),
    ...(lastError !== undefined ? { error: lastError } : {}),
  };
}
