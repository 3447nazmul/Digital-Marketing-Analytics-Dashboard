'use client';

/**
 * Recommendation approval queue (P8, R14–R16). Every item is a
 * draft: approving records the owner's decision and executes
 * NOTHING. The owner applies the change themselves, in the ad
 * platform, if they choose to.
 */
import type { Recommendation } from '@dmad/core';
import { decideRecommendationAction } from '../../app/actions';

export default function ApprovalQueue({
  recommendations,
  workspaceId,
}: {
  recommendations: Recommendation[];
  workspaceId: string;
}) {
  if (recommendations.length === 0) {
    return (
      <section className="card" aria-label="Recommendation approvals">
        <h2>Recommendations awaiting approval</h2>
        <p>
          No recommendations yet. Use “Draft recommendations” to generate
          drafts from this workspace&apos;s numbers.
        </p>
      </section>
    );
  }
  return (
    <section className="card" aria-label="Recommendation approvals">
      <h2>Recommendations awaiting approval</h2>
      {recommendations.map((item) => (
        <article key={item.id} className="alert-row">
          <h3>{item.title}</h3>
          <p>{item.rationale}</p>
          <p className="hint">
            Action type: {item.action_type}. Expected impact score:{' '}
            {item.expected_impact_score.toFixed(2)}. Status: {item.status}.
            {item.status === 'draft' &&
              ' Requires your approval. Approval executes nothing.'}
            {item.decided_at !== null && ` Decided ${item.decided_at}.`}
          </p>
          <details>
            <summary>Evidence (numbers this is based on)</summary>
            <pre>{item.evidence_json}</pre>
          </details>
          {item.status === 'draft' && (
            <form>
              <div className="field">
                <label htmlFor={`note-${item.id}`}>
                  Note (optional, stored with your decision)
                </label>
                <input id={`note-${item.id}`} name="note" type="text" />
              </div>
              <button
                className="btn"
                type="submit"
                formAction={decideRecommendationAction.bind(
                  null,
                  item.id,
                  workspaceId,
                  'approved',
                )}
              >
                Approve
              </button>{' '}
              <button
                className="btn btn-danger"
                type="submit"
                formAction={decideRecommendationAction.bind(
                  null,
                  item.id,
                  workspaceId,
                  'rejected',
                )}
              >
                Reject
              </button>
            </form>
          )}
        </article>
      ))}
    </section>
  );
}
