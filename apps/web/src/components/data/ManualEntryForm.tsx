'use client';

/**
 * Manual metric entry form (P8, Data page). Up to four rows per date.
 * Metric names come from the frozen v1 catalog (KNOWN_METRICS) passed
 * in as props; unknown names are still accepted by the engine as
 * custom diagnostics, but the form only offers catalogued names so a
 * typo cannot silently create a lookalike metric.
 */
import { useState } from 'react';
import { manualEntryAction, type ActionResult } from '../../app/actions';
import { CHANNEL_LABELS, CHANNEL_ORDER } from '../kpi/kpi-format';

interface MetricRow {
  name: string;
  value: string;
  unit: string;
}

const EMPTY_ROW: MetricRow = { name: '', value: '', unit: 'count' };

export default function ManualEntryForm({
  workspaceId,
  metricNames,
  defaultDate,
}: {
  workspaceId: string;
  metricNames: string[];
  defaultDate: string;
}) {
  const [channel, setChannel] = useState<string>('crm_revenue');
  const [date, setDate] = useState(defaultDate);
  const [rows, setRows] = useState<MetricRow[]>([{ ...EMPTY_ROW }]);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [saving, setSaving] = useState(false);

  function setRow(index: number, patch: Partial<MetricRow>): void {
    setRows((current) =>
      current.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }

  async function onSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSaving(true);
    try {
      const outcome = await manualEntryAction({
        workspaceId,
        channel,
        metricDate: date,
        metrics: rows
          .filter((row) => row.name !== '' && row.value.trim() !== '')
          .map((row) => ({
            metricName: row.name,
            metricValue: Number(row.value),
            unit: row.unit,
          })),
      });
      setResult(outcome);
      if (outcome.ok) {
        setRows([{ ...EMPTY_ROW }]);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-label="Manual metric entry">
      <h2>Add figures by hand</h2>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="manual-channel">Channel</label>
          <select
            id="manual-channel"
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            {CHANNEL_ORDER.map((value) => (
              <option key={value} value={value}>
                {CHANNEL_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="manual-date">Date</label>
          <input
            id="manual-date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            required
          />
        </div>
        {rows.map((row, index) => (
          <fieldset key={index} className="card">
            <legend>Row {index + 1}</legend>
            <div className="field">
              <label htmlFor={`manual-name-${index}`}>Metric</label>
              <select
                id={`manual-name-${index}`}
                value={row.name}
                onChange={(event) => setRow(index, { name: event.target.value })}
              >
                <option value="">Choose a metric</option>
                {metricNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`manual-value-${index}`}>Value</label>
              <input
                id={`manual-value-${index}`}
                type="number"
                step="any"
                value={row.value}
                onChange={(event) => setRow(index, { value: event.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`manual-unit-${index}`}>Unit</label>
              <select
                id={`manual-unit-${index}`}
                value={row.unit}
                onChange={(event) => setRow(index, { unit: event.target.value })}
              >
                <option value="count">count</option>
                <option value="currency_cents">currency_cents (minor units)</option>
                <option value="ratio">ratio</option>
              </select>
            </div>
          </fieldset>
        ))}
        <p>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() =>
              setRows((current) =>
                current.length >= 4 ? current : [...current, { ...EMPTY_ROW }],
              )
            }
            disabled={rows.length >= 4}
          >
            Add another row
          </button>{' '}
          <button className="btn" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save manual figures'}
          </button>
        </p>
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
