'use client';

/**
 * "Check goals now" button (P8, Goals page). Runs the P4 evaluator
 * for the visible range and reports the counts. Notifications follow
 * the engine defaults: no email without a configured sender, webhooks
 * only where a subscription exists.
 */
import { useActionState } from 'react';
import {
  checkGoalsAction,
  type ActionResult,
} from '../../app/actions';

const INITIAL_STATE: ActionResult = { ok: true, message: '' };

export default function CheckGoalsButton({
  workspaceId,
  startDate,
  endDate,
}: {
  workspaceId: string;
  startDate: string;
  endDate: string;
}) {
  const [state, formAction] = useActionState(checkGoalsAction, INITIAL_STATE);
  return (
    <div>
      <form action={formAction}>
        <input type="hidden" name="workspace_id" value={workspaceId} />
        <input type="hidden" name="start_date" value={startDate} />
        <input type="hidden" name="end_date" value={endDate} />
        <button className="btn" type="submit">
          Check goals now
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
