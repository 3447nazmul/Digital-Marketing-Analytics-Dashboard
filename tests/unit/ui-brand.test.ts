/**
 * Unit tests for the P8 brand theme helpers (pure module, no core
 * import — safe for client bundles). The hex rule mirrors sanitizeHex
 * in packages/core/src/reports/format.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  BRAND_DEFAULT_ACCENT,
  BRAND_DEFAULT_PRIMARY,
  brandThemeStyle,
  resolveBrandTheme,
} from '../../apps/web/src/lib/brand';

describe('resolveBrandTheme', () => {
  it('uses the workspace colours when both are valid hex', () => {
    const theme = resolveBrandTheme({
      brandLogoUrl: null,
      brandPrimaryHex: '#123456',
      brandAccentHex: '#abcdef',
    });
    expect(theme.primary).toBe('#123456');
    expect(theme.accent).toBe('#abcdef');
    expect(theme.logoUrl).toBeNull();
  });

  it('falls back to the house defaults when colours are missing', () => {
    const theme = resolveBrandTheme({
      brandLogoUrl: null,
      brandPrimaryHex: null,
      brandAccentHex: null,
    });
    expect(theme.primary).toBe(BRAND_DEFAULT_PRIMARY);
    expect(theme.accent).toBe(BRAND_DEFAULT_ACCENT);
  });

  it('falls back per-colour when one value is invalid', () => {
    const theme = resolveBrandTheme({
      brandLogoUrl: 'https://example.com/logo.png',
      brandPrimaryHex: 'not-a-colour',
      brandAccentHex: '#0F2A43',
    });
    expect(theme.primary).toBe(BRAND_DEFAULT_PRIMARY);
    expect(theme.accent).toBe('#0F2A43');
    expect(theme.logoUrl).toBe('https://example.com/logo.png');
  });

  it('rejects short hex, missing hash, and 8-digit hex', () => {
    for (const bad of ['#123', '123456', '#12345678', '#gggggg', '']) {
      const theme = resolveBrandTheme({
        brandLogoUrl: null,
        brandPrimaryHex: bad,
        brandAccentHex: bad,
      });
      expect(theme.primary).toBe(BRAND_DEFAULT_PRIMARY);
      expect(theme.accent).toBe(BRAND_DEFAULT_ACCENT);
    }
  });

  it('accepts uppercase hex unchanged', () => {
    const theme = resolveBrandTheme({
      brandLogoUrl: null,
      brandPrimaryHex: '#E85D00',
      brandAccentHex: '#0F2A43',
    });
    expect(theme.primary).toBe('#E85D00');
    expect(theme.accent).toBe('#0F2A43');
  });
});

describe('brandThemeStyle', () => {
  it('emits the two CSS custom properties for the shell', () => {
    const style = brandThemeStyle({
      primary: '#111111',
      accent: '#222222',
      logoUrl: null,
    });
    expect(style).toMatchObject({
      '--brand-primary': '#111111',
      '--brand-accent': '#222222',
    });
  });
});
