/**
 * Webhook contracts (plan section 5.3): event names, outbound payloads,
 * and subscriptions. Delivery signs every payload with HMAC-SHA256
 * (X-DMAD-Signature header) — implemented by P4.
 */
import { z } from 'zod';
import { dataModeSchema, idSchema, isoDateTimeSchema } from './shared';

/** All outbound webhook event names. */
export const webhookEventSchema = z.enum([
  'data.ingested',
  'goal.breached',
  'anomaly.detected',
  'alert.created',
  'recommendation.drafted',
  'recommendation.decided',
  'report.generated',
]);
export type WebhookEvent = z.infer<typeof webhookEventSchema>;

/** Outbound webhook payload (plan section 5.3 example shape). */
export const webhookPayloadSchema = z.object({
  event_id: idSchema,
  event: webhookEventSchema,
  timestamp: isoDateTimeSchema,
  workspace_id: idSchema,
  data_mode: dataModeSchema,
  data: z.record(z.string(), z.unknown()),
});
export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;

/** POST /api/v1/webhooks request body (plan section 5.2). */
export const webhookSubscriptionCreateSchema = z.object({
  workspace_id: idSchema,
  url: z.string().url(),
  events: z.array(webhookEventSchema).min(1),
});
export type WebhookSubscriptionCreate = z.infer<
  typeof webhookSubscriptionCreateSchema
>;

/** A stored webhook subscription row. */
export const webhookSubscriptionSchema = webhookSubscriptionCreateSchema.extend({
  id: idSchema,
  active: z.boolean(),
  created_at: isoDateTimeSchema,
});
export type WebhookSubscription = z.infer<typeof webhookSubscriptionSchema>;

/**
 * Subscription creation response. The signing secret is returned exactly
 * once, at creation; afterwards only its encrypted form is stored.
 */
export const webhookSubscriptionCreateResponseSchema =
  webhookSubscriptionSchema.extend({
    signing_secret: z.string().min(1),
  });
export type WebhookSubscriptionCreateResponse = z.infer<
  typeof webhookSubscriptionCreateResponseSchema
>;
