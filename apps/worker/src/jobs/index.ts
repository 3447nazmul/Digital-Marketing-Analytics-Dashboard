/**
 * Job registry (P9, plan section 4).
 *
 * Schedules (evaluated per workspace, in the workspace's timezone):
 * - anomaly-scan + goal-check: every 6 hours (00:00, 06:00, 12:00, 18:00).
 * - recommendation-draft: daily 07:00 workspace time.
 * - weekly-report: Monday 08:00 workspace time.
 * Goal-check additionally runs on the weekly (Monday 07:00) and
 * monthly (1st 07:00) cadences with its matching window — see the
 * goal-check job notes for why the period matters.
 */
import { anomalyScanJob } from './anomaly-scan';
import { goalCheckJob } from './goal-check';
import { recommendationDraftJob } from './recommendation-draft';
import { weeklyReportJob } from './weekly-report';
import type { GoalPeriod, JobHandler, JobName } from './types';

export const JOB_HANDLERS: Record<JobName, JobHandler> = {
  'anomaly-scan': anomalyScanJob,
  'goal-check': goalCheckJob,
  'weekly-report': weeklyReportJob,
  'recommendation-draft': recommendationDraftJob,
};

export interface JobSchedule {
  jobName: JobName;
  cronExpression: string;
  /** Goal-check cadence for this schedule (other jobs ignore it). */
  period?: GoalPeriod;
}

export const JOB_SCHEDULES: readonly JobSchedule[] = [
  { jobName: 'anomaly-scan', cronExpression: '0 */6 * * *' },
  { jobName: 'goal-check', cronExpression: '0 */6 * * *', period: 'daily' },
  { jobName: 'goal-check', cronExpression: '0 7 * * 1', period: 'weekly' },
  { jobName: 'goal-check', cronExpression: '0 7 1 * *', period: 'monthly' },
  { jobName: 'recommendation-draft', cronExpression: '0 7 * * *' },
  { jobName: 'weekly-report', cronExpression: '0 8 * * 1' },
];

export type { GoalPeriod, JobHandler, JobName } from './types';
export type { JobContext, JobWindow } from './types';
