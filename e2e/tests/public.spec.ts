import { expect, test } from '@playwright/test';
import { expectAccessible } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

test('landing page states what is real and what plans include', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Infrastructure agents that show their work.');
    // the plan limits shown here are the ones the API enforces
    await expect(page.getByText('250,000', { exact: false }).first()).toBeVisible();
    await page.getByRole('link', { name: 'Start free' }).first().click();
    await expect(page).toHaveURL(/\/login$/);
});

test('landing and sign-in pages have no serious accessibility problems', async ({ page }) => {
    await page.goto('/');
    await expectAccessible(page);
    await page.goto('/login');
    await expectAccessible(page);
});

test('the dashboard sends signed-out visitors to sign in', async ({ page }) => {
    await page.goto('/dashboard/deployments');
    await expect(page).toHaveURL(/\/login/);
});
