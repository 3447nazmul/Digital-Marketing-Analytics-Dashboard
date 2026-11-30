'use client';

/**
 * "Draft recommendations" button (P8, AI page). Runs the P5
 * recommender for the visible range; drafts land in the approval
 * queue and execute nothing (R14–R16).
 */
import { useActionState } from 'react';
import {
  draftRecommendationsAction,
  type ActionResult,
} from '../../app/actions';

const INITIAL_STATE: ActionResult = { ok: true, message: '' };

export default function DraftRecommendationsButton({
  workspaceId,
  startDate,
  endDate,
}: {
  workspaceId: string;
  startDate: string;
  endDate: string;
}) {
  const [state, formAction] = useActionState(
    draftRecommendationsAction,
    INITIAL_STATE,
  );
  return (
    <div>
      <form action={formAction}>
        <input type="hidden" name="workspace_id" value={workspaceId} />
        <input type="hidden" name="start_date" value={startDate} />
        <input type="hidden" name="end_date" value={endDate} />
        <button className="btn" type="submit">
          Draft recommendations
        </button>
      </form>
      {state.message !== '' && (
        <p
          className={
            state.ok
              ? 'form-message form-message-ok'
              : 'form-message form-message-error'
          }
          role={state.ok ? 'status' : 'alert'}
        >
          {state.message}
        </p>
      )}
    </div>
  );
}
