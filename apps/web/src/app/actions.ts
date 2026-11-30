/**
 * Server actions for the dashboard UI (P8).
 *
 * 'use server' module: runs only on the server, so importing
 * @dmad/core (better-sqlite3) here is safe. Client components import
 * these actions by reference; the module itself is never bundled for
 * the browser.
 *
 * Auth note: P7 does not exist yet, so mutations record actor 'web-ui'
 * and take the workspace id explicitly. P7 adds session scoping; these
 * actions must then check the session before acting. Nothing here
 * spends money, edits campaigns, or messages clients (R14–R16): the
 * only writes are workspace data, goals, alert states, recommendation
 * decisions, and reports — all owner-local records.
 */
'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import {
  CsvFileError,
  CsvImportRejectedError,
  InvalidPdfError,
  ManualEntryValidationError,
  PdfDependencyMissingError,
  acknowledgeAlert,
  answerQuestion,
  channelSchema,
  draftRecommendations,
  evaluateGoals,
  generateReportSnapshot,
  generateWeeklySummary,
  goalCreateSchema,
  goals,
  hexColorSchema,
  ingestCsv,
  ingestManualEntry,
  recordDecision,
  renderReportPdf,
  resolveAlert,
  seedDemoWorkspace,
  workspaces,
  type AiAskResponse,
  type DateRange,
  type ManualMetric,
} from '@dmad/core';
import { slugify } from './helpers';
import {
  defaultDateRange,
  ensureDb,
  ensureLocalOwner,
  readWorkspaceRow,
} from './workspace-data';

const WEB_ACTOR_ID = 'web-ui';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function succeed(message: string): ActionResult {
  return { ok: true, message };
}

/** Unique slug for a new workspace name (appends -2, -3, ...). */
function uniqueSlug(
  db: ReturnType<typeof ensureDb>,
  base: string,
): string {
  let slug = base;
  let attempt = 2;
  while (
    db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, slug))
      .get() !== undefined
  ) {
    slug = `${base}-${attempt}`;
    attempt += 1;
  }
  return slug;
}

/**
 * Onboarding step 1 (real workspace): create the workspace and move to
 * step 2. Redirects on success; validation failures return form state.
 */
export async function createWorkspaceAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const name = String(formData.get('name') ?? '').trim();
  const currency = String(formData.get('currency') ?? 'USD')
    .trim()
    .toUpperCase();
  const timezone = String(formData.get('timezone') ?? 'UTC').trim();
  if (name === '') {
    return fail('Workspace name is required.');
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return fail('Currency must be a 3-letter code, for example USD.');
  }
  if (timezone === '') {
    return fail('Timezone is required.');
  }
  let workspaceId: string | null = null;
  try {
    const db = ensureDb();
    const ownerId = ensureLocalOwner(db);
    const slug = uniqueSlug(db, slugify(name));
    const inserted = db
      .insert(workspaces)
      .values({ ownerId, name, slug, currency, timezone, isDemo: 0 })
      .returning({ id: workspaces.id })
      .get();
    workspaceId = inserted.id;
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath('/', 'layout');
  redirect(`/onboarding?step=2&workspace=${workspaceId}`);
}

/** Onboarding step 1 (demo path): load the labelled demo workspace. */
export async function seedDemoAction(): Promise<void> {
  const db = ensureDb();
  const ownerId = ensureLocalOwner(db);
  const result = seedDemoWorkspace(db, ownerId);
  revalidatePath('/', 'layout');
  redirect(`/?workspace=${result.workspaceId}`);
}

/**
 * Onboarding step 2: set the monthly budget and the first goals, then
 * move to step 3. Budget is entered in whole currency units.
 */
export async function completeOnboardingStep2Action(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const workspaceId = String(formData.get('workspace_id') ?? '');
  const budgetRaw = String(formData.get('monthly_budget') ?? '').trim();
  const goalKeys = formData.getAll('goal_kpi_key').map(String);
  const goalOperators = formData.getAll('goal_operator').map(String);
  const goalTargets = formData.getAll('goal_target_value').map(String);
  if (readWorkspaceRow(ensureDb(), workspaceId) === null) {
    return fail('Workspace not found.');
  }
  let budgetCents: number | null = null;
  if (budgetRaw !== '') {
    const parsed = Number(budgetRaw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return fail('Monthly budget must be a number, 0 or more.');
    }
    budgetCents = Math.round(parsed * 100);
  }
  try {
    const db = ensureDb();
    db.update(workspaces)
      .set({ monthlyBudgetCents: budgetCents })
      .where(eq(workspaces.id, workspaceId))
      .run();
    for (let i = 0; i < goalKeys.length; i += 1) {
      const key = goalKeys[i];
      const operator = goalOperators[i];
      const target = goalTargets[i];
      if (key === undefined || key === '' || target === undefined || target === '') {
        continue;
      }
      const parsed = goalCreateSchema.safeParse({
        workspace_id: workspaceId,
        channel: null,
        kpi_key: key,
        operator: operator === 'gte' ? 'gte' : 'lte',
        target_value: Number(target),
        period: 'monthly',
      });
      if (!parsed.success) {
        return fail(
          `Goal ${i + 1} is invalid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
        );
      }
      db.insert(goals)
        .values({
          workspaceId,
          channel: null,
          kpiKey: parsed.data.kpi_key,
          operator: parsed.data.operator,
          targetValue: parsed.data.target_value,
          period: parsed.data.period,
          active: 1,
        })
        .run();
    }
  } catch (error) {
    return fail(errorMessage(error));
  }
  revalidatePath('/', 'layout');
  redirect(`/onboarding?step=3&workspace=${workspaceId}`);
}

export interface UploadResult extends ActionResult {
  batchId?: string;
  rowsInserted?: number;
  rowsRejected?: number;
  dateMin?: string;
  dateMax?: string;
  rejectedLines?: string[];
}

/** CSV upload for the Data page. Returns the batch outcome for display. */
export async function uploadCsvAction(
  _prevState: UploadResult | null,
  formData: FormData,
): Promise<UploadResult> {
  const workspaceId = String(formData.get('workspace_id') ?? '');
  const channelParsed = channelSchema.safeParse(formData.get('channel'));
  const file = formData.get('file');
  if (workspaceId === '' || readWorkspaceRow(ensureDb(), workspaceId) === null) {
    return { ...fail('Workspace not found.'), rowsRejected: 0 };
  }
  if (!channelParsed.success) {
    return { ...fail('Choose a channel first.'), rowsRejected: 0 };
  }
  if (!(file instanceof File) || file.size === 0) {
    return { ...fail('Choose a CSV file to upload.'), rowsRejected: 0 };
  }
  try {
    const db = ensureDb();
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = ingestCsv(
      db,
      workspaceId,
      channelParsed.data,
      buffer,
      file.name,
      WEB_ACTOR_ID,
    );
    revalidatePath('/', 'layout');
    return {
      ok: true,
      message: `Imported ${result.rows_inserted} values from ${file.name}.`,
      batchId: result.batch_id,
      rowsInserted: result.rows_inserted,
      rowsRejected: result.rows_rejected,
      dateMin: result.date_min,
      dateMax: result.date_max,
      rejectedLines: result.rejected.map(
        (row) =>
          `Line ${row.lineNumber}: ${row.column !== undefined ? `${row.column}: ` : ''}${row.message}`,
      ),
    };
  } catch (error) {
    if (error instanceof CsvImportRejectedError) {
      return {
        ...fail('Every data line failed validation, so nothing was written.'),
        rowsRejected: error.rejected.length,
        rejectedLines: error.rejected.map(
          (row) =>
          `Line ${row.lineNumber}: ${row.column !== undefined ? `${row.column}: ` : ''}${row.message}`,
        ),
      };
    }
    if (error instanceof CsvFileError) {
      return { ...fail(error.problems.join('; ')), rowsRejected: 0 };
    }
    return { ...fail(errorMessage(error)), rowsRejected: 0 };
  }
}

/** Manual metric entry for the Data page. */
export async function manualEntryAction(input: {
  workspaceId: string;
  channel: string;
  metricDate: string;
  metrics: Array<{ metricName: string; metricValue: number; unit: string }>;
}): Promise<ActionResult> {
  if (readWorkspaceRow(ensureDb(), input.workspaceId) === null) {
    return fail('Workspace not found.');
  }
  const channelParsed = channelSchema.safeParse(input.channel);
  if (!channelParsed.success) {
    return fail('Choose a channel first.');
  }
  const metrics: ManualMetric[] = [];
  for (const metric of input.metrics) {
    if (
      metric.metricName.trim() === '' ||
      !Number.isFinite(metric.metricValue) ||
      (metric.unit !== 'count' &&
        metric.unit !== 'currency_cents' &&
        metric.unit !== 'ratio')
    ) {
      return fail('Each row needs a metric name, a number, and a unit.');
    }
    metrics.push({
      metric_name: metric.metricName.trim(),
      metric_value: metric.metricValue,
      unit: metric.unit,
    });
  }
  if (metrics.length === 0) {
    return fail('Add at least one metric row.');
  }
  try {
    const db = ensureDb();
    const result = ingestManualEntry(
      db,
      input.workspaceId,
      {
        channel: channelParsed.data,
        metric_date: input.metricDate,
        metrics,
      },
      WEB_ACTOR_ID,
    );
    revalidatePath('/', 'layout');
    return succeed(`Saved ${result.rows_inserted} manual value(s).`);
  } catch (error) {
    if (error instanceof ManualEntryValidationError) {
      return fail(error.problems.join('; '));
    }
    return fail(errorMessage(error));
  }
}

/** Create one KPI goal from the Goals page form. */
export async function createGoalAction(input: {
  workspaceId: string;
  channel: string | null;
  kpiKey: string;
  operator: string;
  targetValue: number;
  period: string;
}): Promise<ActionResult> {
  if (readWorkspaceRow(ensureDb(), input.workspaceId) === null) {
    return fail('Workspace not found.');
  }
  const parsed = goalCreateSchema.safeParse({
    workspace_id: input.workspaceId,
    channel: input.channel,
    kpi_key: input.kpiKey,
    operator: input.operator,
    target_value: input.targetValue,
    period: input.period,
  });
  if (!parsed.success) {
    return fail(parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  try {
    const db = ensureDb();
    db.insert(goals)
      .values({
        workspaceId: input.workspaceId,
        channel: parsed.data.channel ?? null,
        kpiKey: parsed.data.kpi_key,
        operator: parsed.data.operator,
        targetValue: parsed.data.target_value,
        period: parsed.data.period,
        active: 1,
      })
      .run();
    revalidatePath('/goals');
    return succeed('Goal saved.');
  } catch (error) {
    return fail(errorMessage(error));
  }
}

/** Acknowledge an alert (bound-form action from the Goals page). */
export async function acknowledgeAlertAction(
  alertId: string,
  workspaceId: string,
): Promise<void> {
  const db = ensureDb();
  acknowledgeAlert(db, alertId, WEB_ACTOR_ID);
  revalidatePath(`/goals?workspace=${workspaceId}`);
}

/** Resolve an alert (bound-form action from the Goals page). */
export async function resolveAlertAction(
  alertId: string,
  workspaceId: string,
): Promise<void> {
  const db = ensureDb();
  resolveAlert(db, alertId, WEB_ACTOR_ID);
  revalidatePath(`/goals?workspace=${workspaceId}`);
}

function rangeFromFormData(formData: FormData): DateRange | null {
  const startDate = String(formData.get('start_date') ?? '');
  const endDate = String(formData.get('end_date') ?? '');
  if (startDate === '' || endDate === '' || startDate > endDate) {
    return null;
  }
  return { start_date: startDate, end_date: endDate };
}

/** Run goal evaluation now for the visible range (Goals page button). */
export async function checkGoalsAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const workspaceId = String(formData.get('workspace_id') ?? '');
  const range = rangeFromFormData(formData);
  if (range === null) {
    return fail('A valid date range is required.');
  }
  try {
    const db = ensureDb();
    const result = await evaluateGoals(db, workspaceId, range, {
      actorType: 'user',
      actorId: WEB_ACTOR_ID,
    });
    revalidatePath(`/goals?workspace=${workspaceId}`);
    return succeed(
      `Checked ${result.evaluated} goal(s): ${result.created.length} new alert(s), ` +
        `${result.duplicatesSkipped.length} duplicate(s) skipped, ` +
        `${result.skipped.length} skipped (no usable data).`,
    );
  } catch (error) {
    return fail(errorMessage(error));
  }
}

/** Plain-language Q&A for the AI page (AskBar). */
export async function askQuestionAction(input: {
  workspaceId: string;
  question: string;
  range: DateRange;
}): Promise<{ ok: true; response: AiAskResponse } | { ok: false; message: string }> {
  try {
    const db = ensureDb();
    const response = await answerQuestion(
      db,
      input.workspaceId,
      input.question,
      input.range,
      { actorId: WEB_ACTOR_ID },
    );
    return { ok: true, response };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

/** Draft recommendations for the visible range (AI page button). */
export async function draftRecommendationsAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const workspaceId = String(formData.get('workspace_id') ?? '');
  const range = rangeFromFormData(formData);
  if (range === null) {
    return fail('A valid date range is required.');
  }
  try {
    const db = ensureDb();
    const result = await draftRecommendations(db, workspaceId, range, {
      actorId: WEB_ACTOR_ID,
    });
    revalidatePath(`/ai?workspace=${workspaceId}`);
    return succeed(
      `Drafted ${result.recommendations.length} recommendation(s). ` +
        'Approval changes nothing until you act on it yourself (R14–R16).',
    );
  } catch (error) {
    return fail(errorMessage(error));
  }
}

/** Approve or reject one draft recommendation (ApprovalQueue). */
export async function decideRecommendationAction(
  recommendationId: string,
  workspaceId: string,
  decision: 'approved' | 'rejected',
  formData: FormData,
): Promise<void> {
  const db = ensureDb();
  const note = String(formData.get('note') ?? '').trim();
  recordDecision(
    db,
    recommendationId,
    decision,
    WEB_ACTOR_ID,
    note === '' ? undefined : note,
  );
  revalidatePath(`/ai?workspace=${workspaceId}`);
}

/** Generate a report snapshot for the Reports page form. */
export async function generateReportAction(input: {
  workspaceId: string;
  periodStart: string;
  periodEnd: string;
  includeAiSummary: boolean;
}): Promise<ActionResult & { reportId?: string }> {
  try {
    const db = ensureDb();
    let aiSummary: string | null = null;
    if (input.includeAiSummary) {
      // Only a genuinely generated summary counts as one: a fallback
      // summary must NOT be passed, or the report would wrongly claim
      // ai_status "generated" (R21).
      const weekly = await generateWeeklySummary(
        db,
        input.workspaceId,
        input.periodStart,
        input.periodEnd,
        { actorId: WEB_ACTOR_ID },
      );
      if (weekly.ai_status === 'generated') {
        aiSummary = weekly.summary;
      }
    }
    const generated = generateReportSnapshot(
      db,
      input.workspaceId,
      input.periodStart,
      input.periodEnd,
      input.includeAiSummary,
      { aiSummary, createdBy: 'user', actorId: WEB_ACTOR_ID },
    );
    revalidatePath(`/reports?workspace=${input.workspaceId}`);
    return {
      ...succeed(`Report created (${generated.title}).`),
      reportId: generated.id,
    };
  } catch (error) {
    return fail(errorMessage(error));
  }
}

/** Render a stored report to PDF (Reports page button). */
export async function renderPdfAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const reportId = String(formData.get('report_id') ?? '');
  const workspaceId = String(formData.get('workspace_id') ?? '');
  if (reportId === '') {
    return fail('Report not found.');
  }
  try {
    const db = ensureDb();
    const rendered = await renderReportPdf(db, reportId);
    revalidatePath(`/reports?workspace=${workspaceId}`);
    return succeed(`PDF saved (${rendered.byteLength} bytes).`);
  } catch (error) {
    if (error instanceof PdfDependencyMissingError) {
      return fail(
        'PDF rendering needs the headless Chromium browser, which is ' +
          'not downloaded yet (pending approval). The print view still works.',
      );
    }
    if (error instanceof InvalidPdfError) {
      return fail('The browser output was not a valid PDF file.');
    }
    return fail(errorMessage(error));
  }
}

/** White-label brand + budget settings for the Settings page. */
export async function updateBrandAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const workspaceId = String(formData.get('workspace_id') ?? '');
  const logoRaw = String(formData.get('brand_logo_url') ?? '').trim();
  const primaryRaw = String(formData.get('brand_primary_hex') ?? '').trim();
  const accentRaw = String(formData.get('brand_accent_hex') ?? '').trim();
  const budgetRaw = String(formData.get('monthly_budget') ?? '').trim();
  const currency = String(formData.get('currency') ?? '').trim().toUpperCase();
  const timezone = String(formData.get('timezone') ?? '').trim();
  const consent = formData.get('ai_data_consent') === 'on';
  if (readWorkspaceRow(ensureDb(), workspaceId) === null) {
    return fail('Workspace not found.');
  }
  const primaryHex =
    primaryRaw === '' ? null : hexColorSchema.safeParse(primaryRaw);
  const accentHex = accentRaw === '' ? null : hexColorSchema.safeParse(accentRaw);
  if (primaryHex !== null && !primaryHex.success) {
    return fail('Primary colour must look like #E85D00.');
  }
  if (accentHex !== null && !accentHex.success) {
    return fail('Accent colour must look like #0F2A43.');
  }
  if (currency !== '' && !/^[A-Z]{3}$/.test(currency)) {
    return fail('Currency must be a 3-letter code, for example USD.');
  }
  let budgetCents: number | null | undefined;
  if (budgetRaw !== '') {
    const parsed = Number(budgetRaw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return fail('Monthly budget must be a number, 0 or more.');
    }
    budgetCents = Math.round(parsed * 100);
  }
  try {
    const db = ensureDb();
    db.update(workspaces)
      .set({
        brandLogoUrl: logoRaw === '' ? null : logoRaw,
        brandPrimaryHex: primaryHex === null ? null : primaryHex.data,
        brandAccentHex: accentHex === null ? null : accentHex.data,
        ...(budgetCents !== undefined ? { monthlyBudgetCents: budgetCents } : {}),
        ...(currency === '' ? {} : { currency }),
        ...(timezone === '' ? {} : { timezone }),
        aiDataConsent: consent ? 1 : 0,
      })
      .where(eq(workspaces.id, workspaceId))
      .run();
    revalidatePath('/', 'layout');
    return succeed('Brand settings saved.');
  } catch (error) {
    return fail(errorMessage(error));
  }
}
