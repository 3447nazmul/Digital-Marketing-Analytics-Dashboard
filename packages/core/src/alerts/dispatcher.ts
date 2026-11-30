/**
 * Alert persistence and notification dispatch (plan section 4, R17).
 *
 * One entry point — createAlert — owns the whole lifecycle of a new
 * alert: duplicate suppression, insert, activity-log entry, email
 * notification, and webhook emission. Notification failures never fail
 * the alert itself; they are logged and reported in the result.
 *
 * Email and webhook delivery are injected (P6 owns the real SMTP
 * sender; webhooks default to the events module). The dispatcher
 * never spends money, edits campaigns, or messages clients (R14–R16):
 * it only notifies the workspace owner that something needs attention.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { logActivity } from '../activity/logger';
import type { AppDatabase } from '../db/client';
import { alerts, users, workspaces } from '../db/schema';
import {
  alertSchema,
  type Alert,
  type AlertSeverity,
  type AlertStatus,
  type AlertType,
  type Anomaly,
} from '../schemas/alerts';
import type { Channel, DateRange, KpiKey } from '../schemas/shared';
import type { WebhookEvent } from '../schemas/webhooks';
import { emitWebhookEvent } from '../webhooks/events';

/** Map a raw alerts row to the frozen wire type. */
export function mapAlertRow(row: typeof alerts.$inferSelect): Alert {
  return alertSchema.parse({
    id: row.id,
    workspace_id: row.workspaceId,
    type: row.type,
    severity: row.severity,
    channel: row.channel,
    kpi_key: row.kpiKey,
    title: row.title,
    explanation: row.explanation,
    observed_value: row.observedValue,
    expected_value: row.expectedValue,
    date_range_start: row.dateRangeStart,
    date_range_end: row.dateRangeEnd,
    status: row.status,
    created_at: row.createdAt,
  });
}

export interface CreateAlertInput {
  workspaceId: string;
  type: AlertType;
  severity: AlertSeverity;
  channel: Channel | null;
  kpiKey: KpiKey;
  title: string;
  explanation: string;
  observedValue: number | null;
  expectedValue: number | null;
  dateRange: DateRange;
}

/** Outbound email message for an alert notification (P6 sends it). */
export interface AlertEmailMessage {
  to: string;
  subject: string;
  text: string;
}

export type AlertEmailSender = (
  message: AlertEmailMessage,
) => Promise<unknown> | unknown;

/** Webhook emission hook; defaults to the events module. */
export type AlertWebhookEmitter = (
  db: AppDatabase,
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
) => Promise<unknown> | unknown;

export interface NotifyOptions {
  /** Actor recorded in the activity log. Default 'autonomous_worker'. */
  actorType?: 'user' | 'autonomous_worker' | 'mcp_agent' | 'api_client';
  /** Actor id recorded in the activity log. Default 'system'. */
  actorId?: string;
  /** Email sender (P6). When omitted, no email is sent. */
  emailSender?: AlertEmailSender;
  /** Webhook emitter override (tests). Default: emitWebhookEvent. */
  webhookEmitter?: AlertWebhookEmitter;
}

export interface CreateAlertResult {
  alert: Alert;
  /** False when an identical open/acknowledged alert already existed. */
  created: boolean;
  /** True when the owner email notification was attempted and sent. */
  emailSent: boolean;
  /** True when webhook emission was attempted (any outcome). */
  webhooksEmitted: boolean;
}

/**
 * Duplicate identity: same workspace, type, KPI, channel, evaluated
 * range, and expected value, with status open or acknowledged. A
 * resolved alert does not suppress a new breach — resolving means the
 * owner dealt with it, so a fresh breach deserves a fresh alert.
 */
function isDuplicateOf(
  existing: typeof alerts.$inferSelect,
  input: CreateAlertInput,
): boolean {
  if (
    existing.workspaceId !== input.workspaceId ||
    existing.type !== input.type ||
    existing.kpiKey !== input.kpiKey ||
    existing.dateRangeStart !== input.dateRange.start_date ||
    existing.dateRangeEnd !== input.dateRange.end_date
  ) {
    return false;
  }
  const existingChannel = existing.channel ?? null;
  const inputChannel = input.channel ?? null;
  if (existingChannel !== inputChannel) {
    return false;
  }
  const existingExpected = existing.expectedValue ?? null;
  const inputExpected = input.expectedValue ?? null;
  return existingExpected === inputExpected;
}

function alertPayloadData(alert: Alert): Record<string, unknown> {
  return {
    alert_id: alert.id,
    type: alert.type,
    severity: alert.severity,
    channel: alert.channel,
    kpi_key: alert.kpi_key,
    title: alert.title,
    explanation: alert.explanation,
    observed_value: alert.observed_value,
    expected_value: alert.expected_value,
    date_range_start: alert.date_range_start,
    date_range_end: alert.date_range_end,
    status: alert.status,
  };
}

function webhookEventsFor(type: AlertType): WebhookEvent[] {
  const specific: WebhookEvent =
    type === 'goal_breach' ? 'goal.breached' : 'anomaly.detected';
  return [specific, 'alert.created'];
}

/** Look up the workspace owner's email address, if one is stored. */
function ownerEmail(db: AppDatabase, workspaceId: string): string | null {
  const row = db
    .select({ email: users.email })
    .from(workspaces)
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(workspaces.id, workspaceId))
    .get();
  const email = row?.email ?? null;
  return email !== null && email !== '' ? email : null;
}

/**
 * Persist an alert (unless an identical open/acknowledged alert
 * exists), log it, and notify. Returns the alert plus whether it was
 * newly created.
 */
export async function createAlert(
  db: AppDatabase,
  input: CreateAlertInput,
  options: NotifyOptions = {},
): Promise<CreateAlertResult> {
  const actorType = options.actorType ?? 'autonomous_worker';
  const actorId = options.actorId ?? 'system';

  const candidates = db
    .select()
    .from(alerts)
    .where(
      and(
        eq(alerts.workspaceId, input.workspaceId),
        eq(alerts.type, input.type),
      ),
    )
    .all();
  for (const candidate of candidates) {
    const status = candidate.status as AlertStatus;
    if (
      (status === 'open' || status === 'acknowledged') &&
      isDuplicateOf(candidate, input)
    ) {
      return {
        alert: mapAlertRow(candidate),
        created: false,
        emailSent: false,
        webhooksEmitted: false,
      };
    }
  }

  const id = randomUUID();
  db.insert(alerts)
    .values({
      id,
      workspaceId: input.workspaceId,
      type: input.type,
      severity: input.severity,
      channel: input.channel,
      kpiKey: input.kpiKey,
      title: input.title,
      explanation: input.explanation,
      observedValue: input.observedValue,
      expectedValue: input.expectedValue,
      dateRangeStart: input.dateRange.start_date,
      dateRangeEnd: input.dateRange.end_date,
      status: 'open',
    })
    .run();
  const row = db
    .select()
    .from(alerts)
    .where(eq(alerts.id, id))
    .get() as typeof alerts.$inferSelect;
  const alert = mapAlertRow(row);

  logActivity(db, {
    workspaceId: input.workspaceId,
    actorType,
    actorId,
    action: 'alert.created',
    status: 'success',
    summary: `${alert.title} (alert ${alert.id})`,
    metadata: alertPayloadData(alert),
  });

  let emailSent = false;
  if (options.emailSender !== undefined) {
    const to = ownerEmail(db, input.workspaceId);
    if (to !== null) {
      try {
        await options.emailSender({
          to,
          subject: alert.title,
          text:
            `${alert.explanation}\n\n` +
            `Period: ${alert.date_range_start} to ${alert.date_range_end}.\n` +
            `Alert: ${alert.id}. Open the dashboard to review it.`,
        });
        emailSent = true;
      } catch (error) {
        logActivity(db, {
          workspaceId: input.workspaceId,
          actorType,
          actorId,
          action: 'alert.email_failed',
          status: 'failed',
          summary: `Alert email for ${alert.id} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          metadata: { alertId: alert.id },
        });
      }
    }
  }

  let webhooksEmitted = false;
  const emitter: AlertWebhookEmitter =
    options.webhookEmitter ??
    ((dbHandle, wsId, event, data) =>
      emitWebhookEvent(dbHandle, wsId, event, data));
  const data = alertPayloadData(alert);
  for (const event of webhookEventsFor(input.type)) {
    try {
      await emitter(db, input.workspaceId, event, data);
      webhooksEmitted = true;
    } catch (error) {
      logActivity(db, {
        workspaceId: input.workspaceId,
        actorType,
        actorId,
        action: 'alert.webhook_failed',
        status: 'failed',
        summary: `Alert webhook ${event} for ${alert.id} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        metadata: { alertId: alert.id, event },
      });
    }
  }

  return { alert, created: true, emailSent, webhooksEmitted };
}

export interface PersistAnomalyAlertsResult {
  created: Alert[];
  duplicatesSkipped: Alert[];
}

/**
 * Persist deterministic anomaly findings as alerts (one alert per
 * finding, single-day range). Re-running with the same findings is a
 * no-op thanks to createAlert's duplicate suppression.
 */
export async function persistAnomalyAlerts(
  db: AppDatabase,
  workspaceId: string,
  anomalies: readonly Anomaly[],
  options: NotifyOptions = {},
): Promise<PersistAnomalyAlertsResult> {
  const created: Alert[] = [];
  const duplicatesSkipped: Alert[] = [];
  for (const anomaly of anomalies) {
    const result = await createAlert(
      db,
      {
        workspaceId,
        type: 'anomaly',
        severity: anomaly.severity,
        channel: anomaly.channel,
        kpiKey: anomaly.kpi_key,
        title: anomaly.plain_explanation,
        explanation: anomaly.plain_explanation,
        observedValue: anomaly.observed_value,
        expectedValue: anomaly.baseline_median,
        dateRange: { start_date: anomaly.date, end_date: anomaly.date },
      },
      options,
    );
    if (result.created) {
      created.push(result.alert);
    } else {
      duplicatesSkipped.push(result.alert);
    }
  }
  return { created, duplicatesSkipped };
}
