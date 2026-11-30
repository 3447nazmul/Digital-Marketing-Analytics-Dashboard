'use client';

/**
 * White-label brand + budget settings form (P8, Settings page).
 * Colour fields accept empty (fall back to house defaults) or a
 * 6-digit hex. The AI consent checkbox gates every Gemini call for
 * this workspace (R23) — off means deterministic text only.
 */
import { useActionState } from 'react';
import { updateBrandAction, type ActionResult } from '../../app/actions';

const INITIAL_STATE: ActionResult = { ok: true, message: '' };

export interface BrandFormValues {
  brandLogoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
  monthlyBudgetCents: number | null;
  currency: string;
  timezone: string;
  aiDataConsent: number;
}

export default function BrandForm({
  workspaceId,
  values,
}: {
  workspaceId: string;
  values: BrandFormValues;
}) {
  const [state, formAction] = useActionState(updateBrandAction, INITIAL_STATE);
  return (
    <section className="card" aria-label="Brand and budget settings">
      <h2>Brand &amp; budget</h2>
      <form action={formAction}>
        <input type="hidden" name="workspace_id" value={workspaceId} />
        <div className="field">
          <label htmlFor="brand-logo">Logo URL (optional)</label>
          <input
            id="brand-logo"
            name="brand_logo_url"
            type="url"
            defaultValue={values.brandLogoUrl ?? ''}
            placeholder="https://example.com/logo.png"
          />
        </div>
        <div className="field">
          <label htmlFor="brand-primary">Primary colour (optional, hex)</label>
          <input
            id="brand-primary"
            name="brand_primary_hex"
            type="text"
            defaultValue={values.brandPrimaryHex ?? ''}
            placeholder="#E85D00"
          />
        </div>
        <div className="field">
          <label htmlFor="brand-accent">Accent colour (optional, hex)</label>
          <input
            id="brand-accent"
            name="brand_accent_hex"
            type="text"
            defaultValue={values.brandAccentHex ?? ''}
            placeholder="#0F2A43"
          />
        </div>
        <div className="field">
          <label htmlFor="brand-budget">
            Monthly ad budget (whole units, empty means no budget)
          </label>
          <input
            id="brand-budget"
            name="monthly_budget"
            type="number"
            min="0"
            step="1"
            defaultValue={
              values.monthlyBudgetCents === null
                ? ''
                : String(values.monthlyBudgetCents / 100)
            }
          />
        </div>
        <div className="field">
          <label htmlFor="brand-currency">Currency</label>
          <input
            id="brand-currency"
            name="currency"
            type="text"
            defaultValue={values.currency}
            maxLength={3}
          />
        </div>
        <div className="field">
          <label htmlFor="brand-timezone">Timezone</label>
          <input
            id="brand-timezone"
            name="timezone"
            type="text"
            defaultValue={values.timezone}
          />
        </div>
        <div className="field">
          <label htmlFor="brand-consent">
            <input
              id="brand-consent"
              name="ai_data_consent"
              type="checkbox"
              defaultChecked={values.aiDataConsent === 1}
            />{' '}
            Allow AI calls for this workspace (figures are stripped of
            personal details first; off means deterministic summaries
            only)
          </label>
        </div>
        <button className="btn" type="submit">
          Save settings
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
    </section>
  );
}
