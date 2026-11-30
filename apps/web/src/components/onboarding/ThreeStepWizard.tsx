'use client';

/**
 * Three-step onboarding wizard (P8, R2). Exactly three steps: add
 * data, set business details and goals, open the dashboard. Step
 * state lives in the URL (?step=) so a refresh never loses the place;
 * each step submits to a server action that redirects to the next.
 */
import { useActionState } from 'react';
import {
  completeOnboardingStep2Action,
  createWorkspaceAction,
  seedDemoAction,
  type ActionResult,
} from '../../app/actions';
import { workspaceHref } from '../../app/helpers';

const INITIAL_STATE: ActionResult = { ok: true, message: '' };

export interface KpiOption {
  key: string;
  label: string;
}

export default function ThreeStepWizard({
  step,
  workspaceId,
  workspaceName,
  kpiOptions,
}: {
  step: 1 | 2 | 3;
  workspaceId: string | null;
  workspaceName: string | null;
  kpiOptions: KpiOption[];
}) {
  const [createState, createFormAction] = useActionState(
    createWorkspaceAction,
    INITIAL_STATE,
  );
  const [step2State, step2FormAction] = useActionState(
    completeOnboardingStep2Action,
    INITIAL_STATE,
  );

  return (
    <div>
      <ol className="step-list" aria-label="Onboarding progress">
        <li aria-current={step === 1 ? 'step' : undefined}>1. Add data</li>
        <li aria-current={step === 2 ? 'step' : undefined}>
          2. Business &amp; goals
        </li>
        <li aria-current={step === 3 ? 'step' : undefined}>3. Ready</li>
      </ol>

      {step === 1 && (
        <section className="card">
          <h2>Step 1: Add data</h2>
          <p>
            Create a workspace for your business, then add your numbers.
            Or explore the labelled demo workspace first — it takes one
            click and uses sample figures only.
          </p>
          <form action={createFormAction}>
            <div className="field">
              <label htmlFor="ws-name">Business or client name</label>
              <input
                id="ws-name"
                name="name"
                type="text"
                required
                placeholder="Acme Test"
                autoComplete="off"
              />
            </div>
            <div className="field">
              <label htmlFor="ws-currency">Currency</label>
              <input
                id="ws-currency"
                name="currency"
                type="text"
                defaultValue="USD"
                maxLength={3}
              />
            </div>
            <div className="field">
              <label htmlFor="ws-timezone">Timezone</label>
              <input
                id="ws-timezone"
                name="timezone"
                type="text"
                defaultValue="UTC"
              />
            </div>
            {!createState.ok && (
              <p className="form-message form-message-error" role="alert">
                {createState.message}
              </p>
            )}
            <button className="btn" type="submit">
              Create workspace and continue
            </button>
          </form>
          <p className="hint">Or</p>
          <form action={seedDemoAction}>
            <button className="btn btn-secondary" type="submit">
              Explore the demo workspace instead
            </button>
          </form>
        </section>
      )}

      {step === 2 && workspaceId !== null && (
        <section className="card">
          <h2>
            Step 2: Business &amp; goals
            {workspaceName !== null ? ` — ${workspaceName}` : ''}
          </h2>
          <p>
            Set a monthly budget and up to two starting goals. Both are
            optional; you can change them later in Settings and Goals.
          </p>
          <form action={step2FormAction}>
            <input type="hidden" name="workspace_id" value={workspaceId} />
            <div className="field">
              <label htmlFor="monthly-budget">
                Monthly ad budget (whole units, for example 2000)
              </label>
              <input
                id="monthly-budget"
                name="monthly_budget"
                type="number"
                min="0"
                step="1"
                placeholder="2000"
              />
            </div>
            {[0, 1].map((index) => (
              <fieldset key={index} className="card">
                <legend>Goal {index + 1} (optional)</legend>
                <div className="field">
                  <label htmlFor={`goal-key-${index}`}>KPI</label>
                  <select id={`goal-key-${index}`} name="goal_kpi_key" defaultValue="">
                    <option value="">No goal</option>
                    {kpiOptions.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`goal-op-${index}`}>Must stay</label>
                  <select id={`goal-op-${index}`} name="goal_operator">
                    <option value="lte">At or below (≤)</option>
                    <option value="gte">At or above (≥)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`goal-target-${index}`}>
                    Target value (same units as the KPI, for example 2000
                    means $20.00 for cost-per-lead in cents)
                  </label>
                  <input
                    id={`goal-target-${index}`}
                    name="goal_target_value"
                    type="number"
                    step="any"
                    placeholder="2000"
                  />
                </div>
              </fieldset>
            ))}
            {!step2State.ok && (
              <p className="form-message form-message-error" role="alert">
                {step2State.message}
              </p>
            )}
            <button className="btn" type="submit">
              Save and continue
            </button>
          </form>
        </section>
      )}

      {step === 2 && workspaceId === null && (
        <section className="card">
          <h2>Step 2 needs a workspace</h2>
          <p>Complete step 1 first.</p>
          <a className="btn" href="/onboarding?step=1">
            Back to step 1
          </a>
        </section>
      )}

      {step === 3 && (
        <section className="card">
          <h2>Step 3: Ready</h2>
          <p>
            Your workspace is set up. Upload channel CSVs on the Data
            page, or open the dashboard to see what is there so far.
            Empty numbers show “No data yet” — never guesses.
          </p>
          <p>
            <a
              className="btn"
              href={workspaceHref('/', workspaceId)}
            >
              Open the dashboard
            </a>{' '}
            <a
              className="btn btn-secondary"
              href={workspaceHref('/data', workspaceId)}
            >
              Upload data
            </a>
          </p>
        </section>
      )}
    </div>
  );
}
