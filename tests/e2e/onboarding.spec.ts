/**
 * Onboarding E2E (P8, §8): empty state → 3 steps → dashboard with
 * "No data yet" empty states and no demo banner on a real workspace.
 */
import { expect, test } from '@playwright/test';
import { createWorkspaceViaUi, seedDemoViaUi } from './helpers';

test.describe('onboarding', () => {
  test('empty database shows the no-workspace state', async ({ page }) => {
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'No workspace yet' }),
    ).toBeVisible();
    // The same link text also appears in the nav: scope to <main>.
    await expect(
      page
        .getByRole('main')
        .getByRole('link', { name: 'Add your first workspace' }),
    ).toBeVisible();
  });

  test('three steps create a workspace with honest empty states', async ({
    page,
  }) => {
    const workspaceId = await createWorkspaceViaUi(page, 'Acme Test');

    await page.goto(`/?workspace=${workspaceId}`);
    await expect(
      page.getByRole('heading', { name: /Overview — Acme Test/ }),
    ).toBeVisible();
    // Exactly the 8 starter KPIs, all honestly empty (R11).
    const cards = page.locator('.kpi-card');
    await expect(cards).toHaveCount(8);
    await expect(
      page.getByText('No data yet').first(),
    ).toBeVisible();
    // A real workspace never renders the demo banner element (the
    // footer line "Demo data is always labelled" is not the banner).
    await expect(page.locator('.demo-banner')).toHaveCount(0);
  });

  test('demo workspace shows the non-dismissible banner', async ({
    page,
  }) => {
    const workspaceId = await seedDemoViaUi(page);
    await page.goto(`/?workspace=${workspaceId}`);
    const banner = page.locator('.demo-banner');
    await expect(banner).toBeVisible();
    // No dismiss/close control exists inside the banner (R25).
    await expect(
      page.getByRole('button', { name: /dismiss|close/i }),
    ).toHaveCount(0);
    // Demo numbers are real imported figures, not empty states.
    await expect(page.locator('.kpi-card').first()).not.toContainText(
      'No data yet',
    );
  });
});
