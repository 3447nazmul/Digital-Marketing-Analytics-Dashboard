/**
 * Spend vs budget pacing bar (P8). Purely presentational: the engine
 * (P3) computes the ratio; this component only draws it. When the
 * workspace has no budget, pacing is honestly unavailable (R11).
 */
import type { SpendPacing } from '@dmad/core';
import { formatKpiDisplay } from './kpi-format';

export default function PacingBar({
  pacing,
  currency,
}: {
  pacing: SpendPacing | null;
  currency: string;
}) {
  if (pacing === null) {
    return (
      <p>
        No monthly budget is set, so spend pacing is not available. Set a
        budget in Settings or during onboarding.
      </p>
    );
  }
  const ratio = pacing.pacing_ratio ?? 0;
  const width = Math.min(100, Math.max(0, ratio * 100));
  return (
    <div>
      <div
        className="pacing-bar"
        role="progressbar"
        aria-valuenow={Math.round(width)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Spend vs budget"
      >
        <div className="pacing-fill" style={{ width: `${width}%` }} />
      </div>
      <p>
        Spent{' '}
        {formatKpiDisplay(
          pacing.spent_cents,
          'currency_cents',
          'spend_vs_budget_pacing',
          currency,
        )}{' '}
        of{' '}
        {formatKpiDisplay(
          pacing.budget_cents,
          'currency_cents',
          'spend_vs_budget_pacing',
          currency,
        )}{' '}
        budget (
        {pacing.pacing_ratio === null
          ? 'no pacing ratio'
          : `${(pacing.pacing_ratio * 100).toFixed(1)}%`}
        ).{' '}
        {formatKpiDisplay(
          pacing.remaining_cents,
          'currency_cents',
          'spend_vs_budget_pacing',
          currency,
        )}{' '}
        remaining.
      </p>
    </div>
  );
}
