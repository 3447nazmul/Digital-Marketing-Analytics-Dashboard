'use client';

/**
 * Report generation form (P8, Reports page). The AI summary option
 * only counts as "generated" when Gemini actually produced text; a
 * quota fallback is labelled honestly on the report (R21).
 */
import { useState } from 'react';
import { generateReportAction, type ActionResult } from '../../app/actions';
import { workspaceHref } from '../../app/helpers';

export default function ReportForm({
  workspaceId,
  defaultStart,
  defaultEnd,
}: {
  workspaceId: string;
  defaultStart: string;
  defaultEnd: string;
}) {
  const [result, setResult] = useState<(ActionResult & { reportId?: string }) | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    try {
      const outcome = await generateReportAction({
        workspaceId,
        periodStart: String(form.get('period_start') ?? ''),
        periodEnd: String(form.get('period_end') ?? ''),
        includeAiSummary: form.get('include_ai_summary') === 'on',
      });
      setResult(outcome);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-label="Generate a report">
      <h2>Generate a report</h2>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="report-start">Period start</label>
          <input
            id="report-start"
            name="period_start"
            type="date"
            defaultValue={defaultStart}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="report-end">Period end</label>
          <input
            id="report-end"
            name="period_end"
            type="date"
            defaultValue={defaultEnd}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="report-ai">
            <input
              id="report-ai"
              name="include_ai_summary"
              type="checkbox"
            />{' '}
            Include an AI summary (needs a Gemini key and workspace
            consent; otherwise the report says the summary is
            unavailable)
          </label>
        </div>
        <button className="btn" type="submit" disabled={saving}>
          {saving ? 'Generating…' : 'Generate report'}
        </button>
      </form>
      {result !== null && (
        <p
          className={
            result.ok
              ? 'form-message form-message-ok'
              : 'form-message form-message-error'
          }
          role={result.ok ? 'status' : 'alert'}
        >
          {result.message}{' '}
          {result.ok && result.reportId !== undefined && (
            <a href={workspaceHref(`/reports/${result.reportId}/print`, workspaceId)}>
              View the print version
            </a>
          )}
        </p>
      )}
    </section>
  );
}
