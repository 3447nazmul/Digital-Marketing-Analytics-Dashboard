import { describe, expect, it } from 'vitest';
import {
  CHANNEL_COLUMN_SPECS,
  CsvFileError,
  KNOWN_METRICS,
  normalizeHeader,
  parseChannelCsv,
  type Channel,
} from '@dmad/core';

const META_CSV = [
  'Date,Campaign Name,Spend,Impressions,Reach,Results,Frequency,Likes,CPM',
  '2026-10-01,Autumn Lead Drive,35.20,1840,1410,4,1.8,11,10.40',
  '2026-10-02,Autumn Lead Drive,28.75,1520,1190,3,1.6,9,9.85',
  '',
].join('\n');

describe('normalizeHeader', () => {
  it('ignores case, spaces, and dashes', () => {
    expect(normalizeHeader('Campaign Name')).toBe('campaign_name');
    expect(normalizeHeader('  CAMPAIGN-ID ')).toBe('campaign_id');
    expect(normalizeHeader('Spend__Amount')).toBe('spend_amount');
  });
});

describe('parseChannelCsv', () => {
  it('parses a valid Meta CSV with mixed-case headers and aliases', () => {
    const result = parseChannelCsv('meta_ads', META_CSV);
    expect(result.rejected).toEqual([]);
    expect(result.rows).toHaveLength(2);
    const first = result.rows[0];
    expect(first?.lineNumber).toBe(2);
    expect(first?.metricDate).toBe('2026-10-01');
    expect(first?.campaignName).toBe('Autumn Lead Drive');
    const byName = new Map(
      (first?.metrics ?? []).map((metric) => [metric.metricName, metric]),
    );
    expect(byName.get('spend_cents')).toMatchObject({
      metricValue: 3520,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
    });
    expect(byName.get('impressions')).toMatchObject({
      metricValue: 1840,
      metricClass: 'signal',
    });
    expect(byName.get('meta_results')).toMatchObject({
      metricValue: 4,
      metricClass: 'kpi_input',
    });
    expect(byName.get('frequency')).toMatchObject({
      metricValue: 1.8,
      unit: 'ratio',
      metricClass: 'diagnostic',
    });
    expect(byName.get('meta_cpm')).toMatchObject({
      metricValue: 1040,
      unit: 'currency_cents',
      metricClass: 'diagnostic',
    });
  });

  it('accepts Buffer input and integer minor-unit spend columns', () => {
    const csv = 'date,spend_cents,impressions\n2026-10-01,2500,100\n';
    const result = parseChannelCsv('meta_ads', Buffer.from(csv, 'utf8'));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.metrics).toContainEqual({
      metricName: 'spend_cents',
      metricValue: 2500,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
    });
  });

  it('converts major-unit money to integer cents (R11)', () => {
    const result = parseChannelCsv(
      'crm_revenue',
      'date,revenue\n2026-10-01,19.99\n',
    );
    expect(result.rows[0]?.metrics).toContainEqual({
      metricName: 'revenue_cents',
      metricValue: 1999,
      unit: 'currency_cents',
      metricClass: 'kpi_input',
    });
  });

  it('rejects unknown columns with the whole file', () => {
    expect(() =>
      parseChannelCsv('meta_ads', 'date,spend,notes\n2026-10-01,10,hi\n'),
    ).toThrow(CsvFileError);
    try {
      parseChannelCsv('meta_ads', 'date,spend,notes\n2026-10-01,10,hi\n');
    } catch (error) {
      expect(error).toBeInstanceOf(CsvFileError);
      expect((error as CsvFileError).problems.join(' ')).toContain('notes');
    }
  });

  it('rejects duplicate columns after normalisation', () => {
    expect(() =>
      parseChannelCsv('meta_ads', 'date,Spend,SPEND\n2026-10-01,10,20\n'),
    ).toThrow(/duplicate column/);
  });

  it('rejects a missing date column', () => {
    expect(() =>
      parseChannelCsv('meta_ads', 'spend,impressions\n10,100\n'),
    ).toThrow(/missing required column: date/);
  });

  it('rejects a file with no recognised metric columns', () => {
    expect(() => parseChannelCsv('meta_ads', 'date,campaign\n2026-10-01,X\n')).toThrow(
      /no recognised metric columns/,
    );
  });

  it('returns empty rows for a header-only file', () => {
    const result = parseChannelCsv('meta_ads', 'date,spend\n');
    expect(result.rows).toEqual([]);
    expect(result.rejected).toEqual([]);
  });

  it('rejects both spend and spend_cents as ambiguous', () => {
    expect(() =>
      parseChannelCsv(
        'meta_ads',
        'date,spend,spend_cents\n2026-10-01,10,1000\n',
      ),
    ).toThrow(/both map to metric "spend_cents"/);
  });

  it('rejects unbalanced quotes as a file error', () => {
    expect(() =>
      parseChannelCsv('meta_ads', 'date,spend\n2026-10-01,"10\n'),
    ).toThrow(CsvFileError);
  });

  it('reports a bad date with its exact line number and keeps good lines', () => {
    const csv = [
      'date,spend,impressions',
      '2026-10-01,10,100',
      '2026-13-40,20,200',
      '2026-10-03,30,300',
    ].join('\n');
    const result = parseChannelCsv('meta_ads', csv);
    expect(result.rows.map((row) => row.lineNumber)).toEqual([2, 4]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      lineNumber: 3,
      column: 'date',
    });
    expect(result.rejected[0]?.message).toContain('2026-13-40');
  });

  it('rejects negative spend with the exact line number', () => {
    const csv = [
      'date,spend',
      '2026-10-01,10',
      '2026-10-02,-5',
      '2026-10-03,12',
    ].join('\n');
    const result = parseChannelCsv('meta_ads', csv);
    expect(result.rows.map((row) => row.metricDate)).toEqual([
      '2026-10-01',
      '2026-10-03',
    ]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({ lineNumber: 3, column: 'spend' });
  });

  it('rejects non-numeric and non-integer counts per line', () => {
    const csv = [
      'date,sessions',
      '2026-10-01,abc',
      '2026-10-02,1.5',
      '2026-10-03,42',
    ].join('\n');
    const result = parseChannelCsv('ga4', csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.metricDate).toBe('2026-10-03');
    expect(result.rejected.map((error) => error.lineNumber)).toEqual([2, 3]);
  });

  it('rejects out-of-range ratios', () => {
    const result = parseChannelCsv(
      'ga4',
      'date,bounce_rate\n2026-10-01,1.5\n2026-10-02,0.4\n',
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      lineNumber: 2,
      column: 'bounce_rate',
    });
  });

  it('skips empty metric cells and rejects lines with no metrics', () => {
    const csv = [
      'date,spend,impressions',
      '2026-10-01,,100',
      '2026-10-02,,',
      '2026-10-03,10,',
    ].join('\n');
    const result = parseChannelCsv('meta_ads', csv);
    expect(result.rows.map((row) => row.metricDate)).toEqual([
      '2026-10-01',
      '2026-10-03',
    ]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      lineNumber: 3,
      message: 'no metric values on this line',
    });
    expect(result.rows[0]?.metrics).toHaveLength(1);
  });

  it('keeps exact line numbers across blank lines', () => {
    const csv = [
      'date,spend',
      '2026-10-01,10',
      '',
      '2026-10-03,-1',
      '2026-10-04,12',
    ].join('\n');
    const result = parseChannelCsv('meta_ads', csv);
    expect(result.rows.map((row) => row.lineNumber)).toEqual([2, 5]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]?.lineNumber).toBe(4);
  });

  it('rejects rows with the wrong field count', () => {
    const csv = 'date,spend,impressions\n2026-10-01,10\n2026-10-02,20,200\n';
    const result = parseChannelCsv('meta_ads', csv);
    expect(result.rows).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]?.message).toContain('expected 3 columns, found 2');
  });

  it('strips a UTF-8 byte-order mark', () => {
    const result = parseChannelCsv(
      'meta_ads',
      '\uFEFFdate,spend\n2026-10-01,10\n',
    );
    expect(result.rows).toHaveLength(1);
  });

  it('rejects an empty file', () => {
    expect(() => parseChannelCsv('meta_ads', '  \n ')).toThrow(/file is empty/);
  });

  it('has no unit/class conflicts for any metric name across channels', () => {
    const channels: readonly Channel[] = [
      'ga4',
      'google_ads',
      'meta_ads',
      'social',
      'email',
      'seo',
      'crm_revenue',
    ];
    const seen = new Map<string, { unit: string; metricClass: string }>();
    for (const channel of channels) {
      for (const spec of CHANNEL_COLUMN_SPECS[channel].metrics) {
        const previous = seen.get(spec.metricName);
        if (previous !== undefined) {
          expect(previous).toEqual({
            unit: spec.unit,
            metricClass: spec.metricClass,
          });
        } else {
          seen.set(spec.metricName, {
            unit: spec.unit,
            metricClass: spec.metricClass,
          });
        }
      }
    }
    expect(seen.size).toBe(KNOWN_METRICS.size);
  });
});
