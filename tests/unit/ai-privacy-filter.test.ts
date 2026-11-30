import { describe, expect, it } from 'vitest';
import { containsPii, stripPii, stripPiiDeep } from '@dmad/core';

describe('stripPii — emails', () => {
  it('redacts email addresses and counts them', () => {
    const result = stripPii('Contact john.doe@example.com or jane+work@company.co.uk please.');
    expect(result.text).toBe('Contact [EMAIL REDACTED] or [EMAIL REDACTED] please.');
    expect(result.redacted).toBe(true);
    expect(result.redactionCount).toBe(2);
    expect(result.text).not.toContain('john.doe@example.com');
  });
});

describe('stripPii — phone numbers', () => {
  it('redacts international, local, and spaced phone formats', () => {
    expect(stripPii('Call +1 (555) 123-4567.').text).toBe('Call [PHONE REDACTED].');
    expect(stripPii('Call 01712-345678.').text).toBe('Call [PHONE REDACTED].');
    expect(stripPii('Call 0171 234 5678.').text).toBe('Call [PHONE REDACTED].');
  });

  it('never redacts plain numbers, money, or ISO dates', () => {
    expect(stripPii('Spend was 100000 cents on 2026-10-01.').text).toBe(
      'Spend was 100000 cents on 2026-10-01.',
    );
    expect(stripPii('Leads: 40, revenue 400000.').text).toBe('Leads: 40, revenue 400000.');
    expect(stripPii('2026-10-01 to 2026-10-10').redacted).toBe(false);
  });
});

describe('stripPii — street addresses', () => {
  it('redacts a street address with city and ZIP', () => {
    const result = stripPii('Office: 123 Main Street, Springfield, IL 62704.');
    expect(result.text).toBe('Office: [ADDRESS REDACTED].');
    expect(result.redacted).toBe(true);
  });

  it('redacts a parkway address without a ZIP', () => {
    const result = stripPii('Visit 1600 Amphitheatre Parkway, Mountain View.');
    expect(result.text).toBe('Visit [ADDRESS REDACTED].');
  });

  it('leaves bare place names alone', () => {
    expect(stripPii('Based in Springfield.').redacted).toBe(false);
  });
});

describe('stripPii — realistic PII fixture', () => {
  it('removes every PII category from a mixed payload', () => {
    const payload =
      'Client Jane Smith (jane.smith@example.com, +44 20 7946 0958) lives at ' +
      '221B Baker Street, London, NW1 6XE. Spend was 50000 cents on 2026-10-05.';
    const result = stripPii(payload);
    expect(result.text).not.toContain('jane.smith@example.com');
    expect(result.text).not.toContain('7946');
    expect(result.text).not.toContain('Baker Street');
    expect(result.text).toContain('50000 cents');
    expect(result.text).toContain('2026-10-05');
    expect(result.redactionCount).toBe(3);
  });
});

describe('stripPiiDeep', () => {
  it('recurses objects and arrays without mutating the input', () => {
    const input = {
      metric: 'cpl',
      note: 'mail bob@example.com',
      nested: { phone: '01712-345678', keep: 42 },
      list: ['a@b.co', 'clean', 7, null, true],
    };
    const out = stripPiiDeep(input) as typeof input;
    expect(out.note).toBe('mail [EMAIL REDACTED]');
    expect(out.nested.phone).toBe('[PHONE REDACTED]');
    expect(out.nested.keep).toBe(42);
    expect(out.list).toEqual(['[EMAIL REDACTED]', 'clean', 7, null, true]);
    expect(input.note).toBe('mail bob@example.com');
  });

  it('passes non-string leaves through untouched', () => {
    expect(stripPiiDeep(42)).toBe(42);
    expect(stripPiiDeep(null)).toBeNull();
    expect(stripPiiDeep(undefined)).toBeUndefined();
  });
});

describe('containsPii', () => {
  it('detects PII and clean text', () => {
    expect(containsPii('reach me at a@b.co')).toBe(true);
    expect(containsPii('Cost per lead was $25.00.')).toBe(false);
  });
});
