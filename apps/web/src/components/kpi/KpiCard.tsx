'use client';

/**
 * Metric card (P8): value, period comparison, and the audit popover
 * (R10). The popover is a plain toggle — no hover-only content, so it
 * works on touch screens too. A breaching KPI shows the warning badge
 * linking to its alert (R27).
 */
import { useState } from 'react';
import type { DateRange, KpiValue } from '@dmad/core';
import {
  formatDeltaPct,
  formatKpiDisplay,
  provenanceText,
} from './kpi-format';

export interface KpiBreach {
  alertId: string;
  title: string;
}

export default function KpiCard({
  kpi,
  dateRange,
  workspaceId,
  breach,
}: {
  kpi: KpiValue;
  dateRange: DateRange;
  workspaceId: string;
  breach?: KpiBreach | null;
}) {
  const [open, setOpen] = useState(false);
  const currency = kpi.currency ?? 'USD';

  return (
    <section
      className={breach ? 'kpi-card kpi-card-breach' : 'kpi-card'}
      data-kpi-key={kpi.key}
    >
      <h3>{kpi.label}</h3>
      <p className="kpi-value">
        {formatKpiDisplay(kpi.value, kpi.unit, kpi.key, currency)}
      </p>
      <p className="kpi-delta">{formatDeltaPct(kpi.delta_pct)}</p>
      {breach !== null && breach !== undefined && (
        <a
          className="kpi-breach"
          href={`/goals?workspace=${encodeURIComponent(workspaceId)}#alert-${breach.alertId}`}
        >
          Goal breach: {breach.title}
        </a>
      )}
      <div>
        <button
          type="button"
          className="kpi-source-btn"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? 'Hide sources' : 'Show sources'}
        </button>
        {open && (
          <p className="kpi-provenance">
            {provenanceText(kpi.source_labels, kpi.batch_ids, dateRange)}
          </p>
        )}
      </div>
    </section>
  );
}
