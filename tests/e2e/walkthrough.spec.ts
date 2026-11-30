/**
 * Full §8 walkthrough E2E (P8): CSV in → dashboard KPIs → goal
 * breach alert → anomaly on the AI page → PDF-ready print report →
 * client portal shows only its own workspace.
 */
import { expect, test } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceViaUi, uploadCsv } from './helpers';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, 'fixtures', 'google-ads-spike.csv');
// CPL needs generic `leads` rows: channel conversions never count as
// leads (frozen P2/P3 contracts), so the CRM file supplies one lead a
// day while ad spend spikes. Same 30 dates as the ads fixture.
const LEADS_FIXTURE = join(__dirname, 'fixtures', 'crm-leads.csv');

test.describe('end-to-end walkthrough', () => {
  test('csv → kpis → alert → anomaly → report → portal', async ({
    page,
  }) => {
    // Six page loads + two imports + report generation on a cold dev
    // server (first-hit route compiles) need more than the 30s default.
    test.setTimeout(120_000);
    const workspaceId = await createWorkspaceViaUi(page, 'Walkthrough Co');

    // 1. Import: 30 days, 28 flat + 2-day CPL spike (spend spikes,
    // leads stay flat at 1/day, so daily CPL jumps $20 -> $90).
    await uploadCsv(page, workspaceId, 'Google Ads', FIXTURE);
    await uploadCsv(page, workspaceId, 'CRM & Revenue', LEADS_FIXTURE);
    await expect(page.getByText(/Batch /)).toBeVisible();

    // 2. Overview: cost per lead is now a real number, with sources.
    await page.goto(`/?workspace=${workspaceId}`);
    const cplCard = page.locator('.kpi-card', {
      hasText: 'Cost per lead',
    });
    await expect(cplCard).toBeVisible();
    await expect(cplCard).not.toContainText('No data yet');
    await cplCard
      .getByRole('button', { name: /Show sources/i })
      .click();
    await expect(cplCard.getByText(/Import batches:/)).toBeVisible();

    // 3. Goal: cost per lead at or below $20.00 (2000 cents) → breach.
    await page.goto(`/goals?workspace=${workspaceId}`);
    // The Goals page also has a "KPI" table header: select by the
    // goal form's unique control ids.
    await page.locator('#goal-kpi').selectOption('cpl');
    await page.locator('#goal-target').fill('2000');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await expect(page.getByText('Goal saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Check goals now' }).click();
    await expect(
      page.getByText(/1 new alert\(s\)/),
    ).toBeVisible();
    await expect(
      page.locator('.alert-row').first(),
    ).toBeVisible();

    // 4. AI page: the spike is listed as an anomaly.
    await page.goto(`/ai?workspace=${workspaceId}`);
    await expect(
      page.getByRole('heading', { name: 'Anomalies' }),
    ).toBeVisible();
    await expect(
      page.locator('.alert-row').first(),
    ).toContainText(/cpl/i);

    // 5. Report: generate, then open the branded print view.
    // ReportForm is a client component: wait for hydration (in dev the
    // first compile is slow) or the click falls back to a native GET
    // submit that drops ?workspace= from the URL.
    await page.goto(`/reports?workspace=${workspaceId}`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Generate report' }).click();
    await expect(page.getByText(/Report created \(/)).toBeVisible();
    await page.getByRole('link', { name: 'Print view' }).first().click();
    // The branded print view's h1 carries the workspace name.
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'Walkthrough Co',
    );

    // 6. Portal: shows this workspace only — never another workspace.
    await page.goto('/portal/walkthrough-co');
    await expect(
      page.getByRole('heading', { name: 'Walkthrough Co' }),
    ).toBeVisible();
    await expect(page.locator('.kpi-card')).toHaveCount(8);
    await expect(page.getByText('Acme Test')).toHaveCount(0);
    await expect(page.getByText('Demo Bakery')).toHaveCount(0);
    // No owner navigation on the portal.
    await expect(
      page.getByRole('link', { name: /Data|Settings|Goals/ }),
    ).toHaveCount(0);
  });
});
