'use client';

/**
 * Plain-language Q&A bar (P8). The question goes to the P5 engine
 * through a server action; the answer is grounded strictly in the
 * workspace's own numbers. When data is missing the engine says so
 * (R20) — this component never invents an answer.
 */
import { useState } from 'react';
import type { AiAskResponse, DateRange } from '@dmad/core';
import { askQuestionAction } from '../../app/actions';
import { formatGroundedValue } from '../kpi/kpi-format';

type AskState =
  | { status: 'idle' }
  | { status: 'asking' }
  | { status: 'done'; response: AiAskResponse }
  | { status: 'error'; message: string };

export default function AskBar({
  workspaceId,
  range,
  currency,
}: {
  workspaceId: string;
  range: DateRange;
  currency: string;
}) {
  const [question, setQuestion] = useState('');
  const [state, setState] = useState<AskState>({ status: 'idle' });

  async function onSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = question.trim();
    if (trimmed === '') {
      return;
    }
    setState({ status: 'asking' });
    const result = await askQuestionAction({
      workspaceId,
      question: trimmed,
      range,
    });
    if (result.ok) {
      setState({ status: 'done', response: result.response });
    } else {
      setState({ status: 'error', message: result.message });
    }
  }

  return (
    <section className="card" aria-label="Ask about your numbers">
      <h2>Ask about your numbers</h2>
      <p className="hint">
        Ask in plain words. Answers use only this workspace&apos;s
        imported data.
      </p>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="ask-question">Your question</label>
          <input
            id="ask-question"
            name="question"
            type="text"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Why did leads fall compared to last month?"
            autoComplete="off"
          />
        </div>
        <button className="btn" type="submit" disabled={state.status === 'asking'}>
          {state.status === 'asking' ? 'Asking…' : 'Ask'}
        </button>
      </form>
      {state.status === 'error' && (
        <p className="form-message form-message-error" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'done' && (
        <div>
          {state.response.unanswerable && (
            <p className="form-message form-message-error" role="alert">
              This workspace does not have the data to answer that yet.
            </p>
          )}
          <p>{state.response.answer}</p>
          {state.response.grounded_metrics.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Figure</th>
                  <th>Value</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {state.response.grounded_metrics.map((metric) => (
                  <tr key={metric.key}>
                    <td>{metric.key}</td>
                    <td>
                      {formatGroundedValue(metric.key, metric.value, currency)}
                    </td>
                    <td>{metric.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="hint">
            AI status: {state.response.ai_status}. Grounded figures only;
            no benchmarks were invented.
          </p>
        </div>
      )}
    </section>
  );
}
