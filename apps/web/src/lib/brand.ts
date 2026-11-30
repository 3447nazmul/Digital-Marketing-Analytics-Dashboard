import type { CSSProperties } from 'react';

/**
 * White-label brand theme resolution (P8).
 *
 * Pure module: no imports from @dmad/core, so server components, the
 * root layout, and (if ever needed) client components can all use it
 * without pulling better-sqlite3 into a browser bundle. The hex rule
 * mirrors sanitizeHex in packages/core/src/reports/format.ts; keep the
 * two in sync.
 */

export const BRAND_DEFAULT_PRIMARY = '#E85D00';
export const BRAND_DEFAULT_ACCENT = '#0F2A43';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface BrandFields {
  brandLogoUrl: string | null;
  brandPrimaryHex: string | null;
  brandAccentHex: string | null;
}

export interface ResolvedBrandTheme {
  /** Always a valid 6-digit hex colour. */
  primary: string;
  /** Always a valid 6-digit hex colour. */
  accent: string;
  /** Logo URL, or null when the workspace has none. */
  logoUrl: string | null;
}

/**
 * Resolve a workspace's brand colours to always-valid hex values.
 * An invalid or missing stored hex falls back to the house defaults
 * instead of breaking the page (R4 white-label must never render
 * broken styles).
 */
export function resolveBrandTheme(fields: BrandFields): ResolvedBrandTheme {
  return {
    primary:
      fields.brandPrimaryHex !== null &&
      HEX_COLOR_RE.test(fields.brandPrimaryHex)
        ? fields.brandPrimaryHex
        : BRAND_DEFAULT_PRIMARY,
    accent:
      fields.brandAccentHex !== null && HEX_COLOR_RE.test(fields.brandAccentHex)
        ? fields.brandAccentHex
        : BRAND_DEFAULT_ACCENT,
    logoUrl:
      fields.brandLogoUrl !== null && fields.brandLogoUrl.trim() !== ''
        ? fields.brandLogoUrl
        : null,
  };
}

/** CSS custom properties carrying the brand theme into the subtree. */
export function brandThemeStyle(theme: ResolvedBrandTheme): CSSProperties {
  return {
    '--brand-primary': theme.primary,
    '--brand-accent': theme.accent,
  } as CSSProperties;
}
