/**
 * Shared UI helpers for the P8 E2E specs. Every helper returns the
 * workspace id from the redirect URL so specs always navigate with
 * ?workspace= explicitly — never relying on the earliest-workspace
 * fallback.
 */
import { expect, type Page } from '@playwright/test';

export function workspaceIdFromUrl(page: Page): string {
  const id = new URL(page.url()).searchParams.get('workspace');
  expect(id).toBeTruthy();
  return id as string;
}

/** Run the 3-step onboarding through the UI; returns the workspace id. */
export async function createWorkspaceViaUi(
  page: Page,
  name: string,
): Promise<string> {
  await page.goto('/onboarding?step=1');
  await page.getByLabel('Business or client name').fill(name);
  await page
    .getByRole('button', { name: 'Create workspace and continue' })
    .click();
  await page.waitForURL(/step=2/);
  const step2Id = workspaceIdFromUrl(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.waitForURL(/step=3/);
  expect(workspaceIdFromUrl(page)).toBe(step2Id);
  return step2Id;
}

/** Load the labelled demo workspace through the UI. */
export async function seedDemoViaUi(page: Page): Promise<string> {
  await page.goto('/onboarding?step=1');
  await page
    .getByRole('button', { name: 'Explore the demo workspace instead' })
    .click();
  await page.waitForURL(/\?workspace=/);
  return workspaceIdFromUrl(page);
}

/** Upload one CSV file for a channel on the Data page. */
export async function uploadCsv(
  page: Page,
  workspaceId: string,
  channelLabel: string,
  fixturePath: string,
): Promise<void> {
  await page.goto(`/data?workspace=${workspaceId}`);
  // The Data page has two "Channel" labels (CSV upload + manual
  // entry): select by the upload form's unique control ids.
  await page.locator('#csv-channel').selectOption({ label: channelLabel });
  await page.locator('#csv-file').setInputFiles(fixturePath);
  await page
    .getByRole('button', { name: 'Upload and import' })
    .click();
  await expect(
    page.getByText(/Imported \d+ values from/),
  ).toBeVisible();
}
