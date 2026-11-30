/**
 * Recommendation-draft job (P9, plan section 4 + R13–R16).
 *
 * Daily 07:00 workspace time: drafts ranked recommendations grounded
 * strictly in workspace metrics. Every draft is saved with status
 * 'draft' and requires_owner_approval=true (P5 contract); approval
 * executes nothing. The job never spends money, edits campaigns, or
 * messages clients — there is no code path here that can.
 *
 * The window is the 30 days ending at the latest imported date (P5's
 * Q&A default). With no imported data the job completes with zero
 * drafts and an explicit reason instead of guessing.
 */
import {
  detectAnomalies,
  draftRecommendations,
  type AppDatabase,
} from '@dmad/core';
import { addDays, hasMetricRows, latestMetricDate, localDateString } from './shared';
import type { JobHandler, JobWindow } from './types';
import type { WorkspaceRow } from './shared';

export const recommendationDraftJob: JobHandler = {
  windowFor(db, workspace, now) {
    const latest = latestMetricDate(db, workspace);
    const end = latest ?? localDateString(now, workspace.timezone);
    const start = addDays(end, -29);
    return { key: `recs:${start}..${end}`, startDate: start, endDate: end };
  },
  async run(db, workspace, window, ctx) {
    if (!hasMetricRows(db, workspace)) {
      return {
        recommendations_drafted: 0,
        reason: 'no_data',
        ai_status: 'skipped',
      };
    }
    const anomalies = detectAnomalies(db, workspace.id).anomalies;
    const result = await draftRecommendations(
      db,
      workspace.id,
      { start_date: window.startDate, end_date: window.endDate },
      { gemini: ctx.gemini, anomalies, actorId: 'worker' },
    );
    return {
      recommendations_drafted: result.recommendations.length,
      titles: result.recommendations.map((rec) => rec.title),
      all_require_owner_approval: result.recommendations.every(
        (rec) => rec.requires_owner_approval === true,
      ),
      all_drafts: result.recommendations.every((rec) => rec.status === 'draft'),
      ai_status: result.ai_status,
      data_mode: result.data_mode,
    };
  },
};
