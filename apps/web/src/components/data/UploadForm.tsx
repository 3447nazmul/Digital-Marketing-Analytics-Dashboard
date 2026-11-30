'use client';

/**
 * CSV upload form (P8, Data page). Shows the required columns for the
 * chosen channel (from the frozen parser specs) before upload, and
 * the exact line-level outcome after it. Rejected rows never write
 * partial data (P2 contract).
 */
import { useActionState, useState } from 'react';
import { uploadCsvAction, type UploadResult } from '../../app/actions';
import { CHANNEL_LABELS, CHANNEL_ORDER } from '../kpi/kpi-format';

export interface ColumnHint {
  column: string;
  metric: string;
  unit: string;
}

const INITIAL_STATE: UploadResult = {
  ok: true,
  message: '',
  rowsRejected: 0,
};

export default function UploadForm({
  workspaceId,
  columnHints,
}: {
  workspaceId: string;
  columnHints: Record<string, ColumnHint[]>;
}) {
  const [state, formAction] = useActionState(uploadCsvAction, INITIAL_STATE);
  const [channel, setChannel] = useState<string>(CHANNEL_ORDER[0] ?? 'ga4');
  const hints = columnHints[channel] ?? [];

  return (
    <section className="card" aria-label="Upload a CSV file">
      <h2>Upload a CSV file</h2>
      <form action={formAction}>
        <input type="hidden" name="workspace_id" value={workspaceId} />
        <div className="field">
          <label htmlFor="csv-channel">Channel</label>
          <select
            id="csv-channel"
            name="channel"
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
          <label htmlFor="csv-file">CSV file</label>
          <input id="csv-file" name="file" type="file" accept=".csv,text/csv" required />
        </div>
        <button className="btn" type="submit">
          Upload and import
        </button>
      </form>
      {hints.length > 0 && (
        <div>
          <h3>Columns for {CHANNEL_LABELS[channel]}</h3>
          <p className="hint">
            The file needs a <code>date</code> column (YYYY-MM-DD) plus
            these metric columns:
          </p>
          <table>
            <thead>
              <tr>
                <th>Column</th>
                <th>Metric stored</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              {hints.map((hint) => (
                <tr key={hint.column}>
                  <td>
                    <code>{hint.column}</code>
                  </td>
                  <td>
                    <code>{hint.metric}</code>
                  </td>
                  <td>{hint.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!state.ok && (
        <p className="form-message form-message-error" role="alert">
          {state.message}
        </p>
      )}
      {state.ok && state.message !== '' && (
        <div>
          <p className="form-message form-message-ok" role="status">
            {state.message}
            {state.batchId !== undefined && (
              <>
                {' '}
                Batch <code>{state.batchId}</code>
                {state.dateMin !== undefined &&
                  state.dateMax !== undefined &&
                  ` (${state.dateMin} to ${state.dateMax})`}
                .
              </>
            )}
            {state.rowsRejected !== undefined &&
              state.rowsRejected > 0 &&
              ` ${state.rowsRejected} line(s) were skipped.`}
          </p>
          {state.rejectedLines !== undefined &&
            state.rejectedLines.length > 0 && (
              <details>
                <summary>Skipped lines</summary>
                <ul>
                  {state.rejectedLines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
            )}
        </div>
      )}
    </section>
  );
}
