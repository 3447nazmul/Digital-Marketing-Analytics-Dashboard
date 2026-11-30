/**
 * Anomaly-scan job (P9, plan section 4).
 *
 * Deterministic, zero AI tokens: detect anomalies over the rolling
 * 28-day baseline and persist new findings as alerts. The window key
 * is the latest metric date, so re-running with unchanged data is a
 * no-op (the lock row is already completed) and newly arrived data
 * gets a fresh window.
 */
import {
  detectAnomalies,
  persistAnomalyAlerts,
  type AppDatabase,
} from '@dmad/core';
import { latestMetricDate, localDateString } from './shared';
import type { JobHandler, JobWindow } from './types';
import type { WorkspaceRow } from './shared';

function windowFor(
  db: AppDatabase,
  workspace: WorkspaceRow,
  now: Date,
): JobWindow {
  const latest = latestMetricDate(db, workspace);
  const key = latest ?? `empty:${localDateString(now, workspace.timezone)}`;
  return { key, startDate: latest ?? '', endDate: latest ?? '' };
}

export const anomalyScanJob: JobHandler = {
  windowFor,
  async run(db, workspace, _window, ctx) {
    const report = detectAnomalies(db, workspace.id);
    const persisted = await persistAnomalyAlerts(db, workspace.id, report.anomalies, {
      actorType: 'autonomous_worker',
      actorId: 'worker',
      emailSender: ctx.emailSender,
      webhookEmitter: ctx.webhookEmitter,
    });
    return {
      anomalies_found: report.anomalies.length,
      alerts_created: persisted.created.length,
      duplicates_skipped: persisted.duplicatesSkipped.length,
      data_mode: report.data_mode,
    };
  },
};
