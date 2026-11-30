/**
 * Client portal specs (P8, §8): the portal shows ONLY its own
 * workspace, has no owner navigation, and unknown slugs 404.
 * Token verification is P7-owned; these specs cover the slug-scoped
 * read-only view that exists today.
 *
 * NOT RUN — Chromium download + TypeScript 7 config-load fix pending.
 * See tests/e2e/playwright.config.ts.
 */
import { expect, test } from '@playwright/test';
import { createWorkspaceViaUi, seedDemoViaUi } from './helpers';

test.describe('client portal', () => {
  test('unknown slug renders the not-found page', async ({ page }) => {
    await page.goto('/portal/no-such-workspace');
    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible();
  });

  test('portal shows only its own workspace, with no owner nav', async ({
    page,
  }) => {
    await createWorkspaceViaUi(page, 'Portal Owner Co');
    await seedDemoViaUi(page);

    await page.goto('/portal/demo-acme-bakes');
    await expect(
      page.getByRole('heading', { name: 'Demo Bakery - Acme Bakes' }),
    ).toBeVisible();
    await expect(page.getByText('DEMO DATA')).toBeVisible();
    await expect(page.locator('.kpi-card')).toHaveCount(8);
    // No other workspace's name leaks onto the portal.
    await expect(page.getByText('Portal Owner Co')).toHaveCount(0);
    // No owner navigation links.
    await expect(
      page.getByRole('link', { name: /Overview|Data|Goals|AI insights|Reports|Activity|Settings/ }),
    ).toHaveCount(0);
    // No forms or action buttons on the portal.
    await expect(page.locator('form')).toHaveCount(0);
  });
});
