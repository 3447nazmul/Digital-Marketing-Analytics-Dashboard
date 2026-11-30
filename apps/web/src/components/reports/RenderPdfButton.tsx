'use client';

/**
 * "Render PDF" button for one report row (P8). Uses the Playwright
 * renderer through a server action. When the Chromium browser is not
 * downloaded yet, the honest pending-approval message is shown and
 * the print view remains the working path.
 */
import { useActionState } from 'react';
import { renderPdfAction, type ActionResult } from '../../app/actions';

const INITIAL_STATE: ActionResult = { ok: true, message: '' };

export default function RenderPdfButton({
  reportId,
  workspaceId,
}: {
  reportId: string;
  workspaceId: string;
}) {
  const [state, formAction] = useActionState(renderPdfAction, INITIAL_STATE);
  return (
    <span>
      <form action={formAction} style={{ display: 'inline' }}>
        <input type="hidden" name="report_id" value={reportId} />
        <input type="hidden" name="workspace_id" value={workspaceId} />
        <button className="btn btn-secondary" type="submit">
          Render PDF
        </button>
      </form>
      {state.message !== '' && (
        <span
          className={
            state.ok
              ? 'form-message form-message-ok'
              : 'form-message form-message-error'
          }
          role={state.ok ? 'status' : 'alert'}
        >
          {state.message}
        </span>
      )}
    </span>
  );
}
