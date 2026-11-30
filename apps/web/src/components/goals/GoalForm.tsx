'use client';

/**
 * Goal creation form (P8, Goals page). Validates through the frozen
 * goal schema on the server; the target uses the KPI's own units
 * (cents for money KPIs — the hint says so plainly).
 */
import { useState } from 'react';
import { createGoalAction, type ActionResult } from '../../app/actions';
import { CHANNEL_LABELS, CHANNEL_ORDER } from '../kpi/kpi-format';
import type { KpiOption } from '../onboarding/ThreeStepWizard';

export default function GoalForm({
  workspaceId,
  kpiOptions,
}: {
  workspaceId: string;
  kpiOptions: KpiOption[];
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const targetRaw = String(form.get('target_value') ?? '');
    setSaving(true);
    try {
      const outcome = await createGoalAction({
        workspaceId,
        channel: (() => {
          const channel = String(form.get('channel') ?? '');
          return channel === '' ? null : channel;
        })(),
        kpiKey: String(form.get('kpi_key') ?? ''),
        operator: String(form.get('operator') ?? 'lte'),
        targetValue: Number(targetRaw),
        period: String(form.get('period') ?? 'monthly'),
      });
      setResult(outcome);
      if (outcome.ok) {
        event.currentTarget.reset();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-label="Create a goal">
      <h2>Create a goal</h2>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="goal-channel">Channel (optional)</label>
          <select id="goal-channel" name="channel" defaultValue="">
            <option value="">All channels (owner overview)</option>
            {CHANNEL_ORDER.map((value) => (
              <option key={value} value={value}>
                {CHANNEL_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="goal-kpi">KPI</label>
          <select id="goal-kpi" name="kpi_key" required defaultValue="">
            <option value="" disabled>
              Choose a KPI
            </option>
            {kpiOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="goal-operator">Must stay</label>
          <select id="goal-operator" name="operator">
            <option value="lte">At or below (≤)</option>
            <option value="gte">At or above (≥)</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="goal-target">
            Target value (KPI units — money KPIs use cents, so 2000 means
            $20.00)
          </label>
          <input
            id="goal-target"
            name="target_value"
            type="number"
            step="any"
            required
          />
        </div>
        <div className="field">
          <label htmlFor="goal-period">Checked every</label>
          <select id="goal-period" name="period">
            <option value="daily">Day</option>
            <option value="weekly">Week</option>
            <option value="monthly">Month</option>
          </select>
        </div>
        <button className="btn" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save goal'}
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
          {result.message}
        </p>
      )}
    </section>
  );
}
