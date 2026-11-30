/**
 * Unit tests for the P8 KPI display formatters (pure module, no core
 * import — safe for client bundles). Null is always "No data yet",
 * never zero; money is minor units.
 */
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_LABELS,
  CHANNEL_ORDER,
  formatDeltaPct,
  formatGroundedValue,
  formatKpiDisplay,
  provenanceText,
} from '../../apps/web/src/components/kpi/kpi-format';

describe('formatKpiDisplay', () => {
  it('renders null as "No data yet" for every unit', () => {
    expect(formatKpiDisplay(null, 'count', 'leads', 'USD')).toBe('No data yet');
    expect(formatKpiDisplay(null, 'currency_cents', 'spend_cents', 'USD')).toBe(
      'No data yet',
    );
    expect(formatKpiDisplay(null, 'ratio', 'roas', 'USD')).toBe('No data yet');
  });

  it('formats money from integer minor units', () => {
    expect(formatKpiDisplay(250000, 'currency_cents', 'spend_cents', 'USD')).toBe(
      '$2,500.00',
    );
    expect(formatKpiDisplay(0, 'currency_cents', 'spend_cents', 'USD')).toBe(
      '$0.00',
    );
  });

  it('formats counts with grouping and no decimals', () => {
    expect(formatKpiDisplay(1234567, 'count', 'leads', 'USD')).toBe('1,234,567');
    expect(formatKpiDisplay(0, 'count', 'leads', 'USD')).toBe('0');
  });

  it('formats rates as percentages and ROAS with an x suffix', () => {
    expect(
      formatKpiDisplay(0.25, 'ratio', 'lead_to_customer_rate', 'USD'),
    ).toBe('25.0%');
    expect(formatKpiDisplay(4, 'ratio', 'roas', 'USD')).toBe('4.00x');
    expect(formatKpiDisplay(0.5, 'ratio', 'some_other_ratio', 'USD')).toBe(
      '0.50',
    );
  });
});

describe('formatDeltaPct', () => {
  it('signs positive deltas and leaves negative ones signed', () => {
    expect(formatDeltaPct(12.34)).toBe('+12.3% vs previous period');
    expect(formatDeltaPct(-4.56)).toBe('-4.6% vs previous period');
    expect(formatDeltaPct(0)).toBe('+0.0% vs previous period');
  });

  it('says there is no comparison when the delta is null', () => {
    expect(formatDeltaPct(null)).toBe('No previous-period comparison');
  });
});

describe('provenanceText', () => {
  it('names sources, batches, and the exact range', () => {
    expect(
      provenanceText(['ga4.csv', 'ads.csv'], ['batch-1'], {
        start_date: '2026-10-01',
        end_date: '2026-10-31',
      }),
    ).toBe(
      'Sources: ga4.csv, ads.csv. Import batches: batch-1. ' +
        'Date range: 2026-10-01 to 2026-10-31.',
    );
  });

  it('says "none" when there are no sources or batches', () => {
    expect(
      provenanceText([], [], {
        start_date: '2026-10-01',
        end_date: '2026-10-31',
      }),
    ).toContain('Sources: none. Import batches: none.');
  });
});

describe('formatGroundedValue', () => {
  it('infers money from _cents keys and rates from rate keys', () => {
    expect(formatGroundedValue('spend_cents', 250000, 'USD')).toBe('$2,500.00');
    expect(formatGroundedValue('lead_to_customer_rate', 0.25, 'USD')).toBe(
      '25.0%',
    );
    expect(formatGroundedValue('leads', 40, 'USD')).toBe('40');
    expect(formatGroundedValue('spend_cents', null, 'USD')).toBe('No data yet');
  });
});

describe('channel labels', () => {
  it('covers all seven channels in engine order', () => {
    expect(CHANNEL_ORDER).toEqual([
      'ga4',
      'google_ads',
      'meta_ads',
      'social',
      'email',
      'seo',
      'crm_revenue',
    ]);
    for (const channel of CHANNEL_ORDER) {
      expect(CHANNEL_LABELS[channel]).toBeTruthy();
    }
  });
});
