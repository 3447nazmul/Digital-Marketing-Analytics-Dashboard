/**
 * PII filter (rule R23).
 *
 * Raw client PII — emails, phone numbers, street addresses — must be
 * stripped from every payload before any AI API call. This module is
 * the single chokepoint: analyst, Q&A, and recommender all pass their
 * prompt payloads through stripPii/stripPiiDeep first.
 *
 * Deliberate precision choices (documented, tested):
 * - Phone matching requires separators, parentheses, or a leading +
 *   between digit groups, so plain numbers (money, counts, ISO dates)
 *   are never redacted. A date-shaped match (YYYY-MM-DD) is skipped.
 * - Street matching requires a house number plus a street suffix, so
 *   bare place names survive.
 * - Redaction is lossy by design: the original value never reaches the
 *   model, and the placeholder names the category that was removed.
 */
import { isValidCalendarDate } from '../schemas/shared';

export const EMAIL_REDACTED = '[EMAIL REDACTED]';
export const PHONE_REDACTED = '[PHONE REDACTED]';
export const ADDRESS_REDACTED = '[ADDRESS REDACTED]';

const EMAIL_RE =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const STREET_SUFFIXES =
  'Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Way|Court|Ct|Place|Pl|Square|Sq|Parkway|Pkwy|Trail|Trl|Highway|Hwy|Circle|Cir';
const ADDRESS_RE = new RegExp(
  `\\b\\d{1,6}[A-Za-z]?\\s+(?:[A-Za-z0-9.'-]+\\s+){1,4}(?:${STREET_SUFFIXES})\\b` +
    `(?:\\s+(?:Apt\\.?|Unit|Suite|#)\\s*[A-Za-z0-9-]+)?` +
    `(?:\\s*,\\s*[A-Za-z][A-Za-z' -]*[A-Za-z])?` +
    `(?:\\s*,\\s*(?:[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?|[A-Z]{1,2}\\d[A-Z\\d]?\\s*\\d[A-Z]{2}))?`,
  'gi',
);

/**
 * Phone-like sequences: an optional country code, then digit groups
 * joined by spaces, dashes, dots, or parentheses (at least one
 * separator), 7–15 digits total. The lookbehind keeps the match from
 * starting mid-number, and the date/digit guards below keep plain
 * numbers and ISO dates untouched.
 */
const PHONE_RE =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?)?\(?\d{1,5}\)?(?:[\s.-]\(?\d{1,6}\)?){1,4}\b/g;

export interface StripPiiResult {
  text: string;
  redacted: boolean;
  redactionCount: number;
}

/** Strip PII from one string. Addresses first (they contain numbers). */
export function stripPii(text: string): StripPiiResult {
  let redactionCount = 0;
  let result = text.replace(ADDRESS_RE, () => {
    redactionCount += 1;
    return ADDRESS_REDACTED;
  });
  result = result.replace(EMAIL_RE, () => {
    redactionCount += 1;
    return EMAIL_REDACTED;
  });
  result = result.replace(PHONE_RE, (match) => {
    // A date-shaped match is data, not a phone number (R20 honesty:
    // never destroy the dates the analysis is about).
    if (isValidCalendarDate(match)) {
      return match;
    }
    const digits = match.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      return match;
    }
    redactionCount += 1;
    return PHONE_REDACTED;
  });
  return { text: result, redacted: redactionCount > 0, redactionCount };
}

/** True when the string contains anything stripPii would remove. */
export function containsPii(text: string): boolean {
  return stripPii(text).redacted;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively strip PII from every string in a JSON-like value, without
 * mutating the input. Non-string leaves pass through untouched.
 */
export function stripPiiDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return stripPii(value).text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPiiDeep(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = stripPiiDeep(entry);
    }
    return out;
  }
  return value;
}
