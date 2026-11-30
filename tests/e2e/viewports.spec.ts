/**
 * Viewport specs (P8, §8): the overview renders at 375px (phone) and
 * 1280px (desktop) with no horizontal overflow and the KPI grid
 * intact.
 */
import { expect, test } from '@playwright/test';
import { seedDemoViaUi } from './helpers';

async function assertNoHorizontalOverflow(
  page: import('@playwright/test').Page,
): Promise<void> {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe('viewports', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('overview at 375px: KPI grid renders, no horizontal overflow', async ({
    page,
  }) => {
    const workspaceId = await seedDemoViaUi(page);
    await page.goto(`/?workspace=${workspaceId}`);
    await expect(page.locator('.kpi-card')).toHaveCount(8);
    await expect(page.locator('.demo-banner')).toBeVisible();
    await assertNoHorizontalOverflow(page);
  });
});

test.describe('viewports', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('overview at 1280px: KPI grid renders, no horizontal overflow', async ({
    page,
  }) => {
    const workspaceId = await seedDemoViaUi(page);
    await page.goto(`/?workspace=${workspaceId}`);
    await expect(page.locator('.kpi-card')).toHaveCount(8);
    await assertNoHorizontalOverflow(page);
  });

  test('demo workspace can be seeded twice without duplicating', async ({
    page,
  }) => {
    // The seeder is idempotent by slug (P2): the second seed returns
    // the same workspace instead of creating a second demo.
    const first = await seedDemoViaUi(page);
    const second = await seedDemoViaUi(page);
    expect(second).toBe(first);
  });
});
