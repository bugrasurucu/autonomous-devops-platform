import { expect, test } from '@playwright/test';
import { api, expectAccessible } from './helpers';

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

test('variables are saved by name, read from a .env file, and never shown again', async ({ page }) => {
    await page.goto('/dashboard/deployments/new');
    await page.getByLabel('Repository', { exact: true }).fill('orbitron-e2e-missing/variables-0000');
    await page.getByRole('button', { name: 'Start the pipeline' }).click();
    await expect(page).toHaveURL(/\/dashboard\/deployments\/dep-/);
    const deployId = new URL(page.url()).pathname.split('/').pop()!;

    const panel = page.locator('section.panel', { has: page.getByRole('heading', { name: 'Variables', exact: true }) });
    const names = panel.getByRole('list', { name: 'Variables of this app' });
    await panel.getByLabel('Name', { exact: true }).fill('API_TOKEN');
    await panel.getByLabel('Value', { exact: true }).fill('e2e-value-one');
    await panel.getByRole('button', { name: 'Save variable' }).click();
    await expect(names).toContainText('API_TOKEN');
    await expect(panel.getByLabel('Value', { exact: true })).toHaveValue('');

    // a line that is no variable stops the whole paste, and is named by its number
    await panel.getByText('Paste a .env file').click();
    const file = panel.getByLabel('One NAME=value on each line');
    await file.fill('# local\nMODE=e2e\nnot a variable');
    await panel.getByRole('button', { name: 'Save these' }).click();
    await expect(panel.getByRole('alert')).toContainText('Line 3');
    await expect(names).not.toContainText('MODE');
    await file.fill('# local\nMODE=e2e\nexport API_TOKEN="e2e-value-two"');
    await panel.getByRole('button', { name: 'Save these' }).click();
    await expect(names.getByRole('listitem')).toHaveCount(2);
    await expect(file).toHaveValue('');

    // the platform's own name is refused with the reason
    await panel.getByLabel('Name', { exact: true }).fill('PORT');
    await panel.getByLabel('Value', { exact: true }).fill('80');
    await panel.getByRole('button', { name: 'Save variable' }).click();
    await expect(panel.getByRole('alert')).toContainText('PORT is set by Orbitron');
    await expectAccessible(page);

    const read = await api<{ variables: Array<Record<string, string>> }>(page, 'GET', `/deployments/${deployId}/variables`);
    expect(read.data.variables.map((v) => Object.keys(v).sort())).toEqual([['name', 'updatedAt'], ['name', 'updatedAt']]);
    for (const path of [`/deployments/${deployId}`, `/deployments/${deployId}/variables`, '/tenants/audit-logs']) {
        expect(JSON.stringify((await api(page, 'GET', path)).data)).not.toContain('e2e-value');
    }

    await names.getByRole('button', { name: 'Remove MODE' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(names.getByRole('listitem')).toHaveCount(1);
    await expect(names).toContainText('API_TOKEN');
});
