import { expect, test } from '@playwright/test';
import { expectAccessible } from './helpers';

test('a repository that cannot be read fails at analysis and nothing else runs', async ({ page }) => {
    await page.goto('/dashboard/deployments/new');
    await expectAccessible(page);

    await page.getByLabel('Repository', { exact: true }).fill('orbitron-e2e-missing/nothing-here-0000');
    await page.getByRole('button', { name: 'Start the pipeline' }).click();
    await expect(page).toHaveURL(/\/dashboard\/deployments\/dep-/);

    const ledger = page.locator('ol.ledger > li');
    await expect(ledger).toHaveCount(7);
    // the analysis fails honestly: no stack is invented for a repository nobody could read. Without a token the
    // host may also answer with its rate limit, which must be named as such
    await expect(ledger.first()).toContainText('failed', { timeout: 30_000 });
    await expect(ledger.first()).toContainText(/not found|rate limit is used up/i);
    // stages the run never reached say so instead of waiting their turn
    for (let i = 1; i < 7; i++) await expect(ledger.nth(i)).toContainText('not run');
    await expect(page.getByText('Not released.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible();

    await page.getByRole('link', { name: 'Deployments' }).first().click();
    await expect(page.getByText('nothing-here-0000').first()).toBeVisible();
});
