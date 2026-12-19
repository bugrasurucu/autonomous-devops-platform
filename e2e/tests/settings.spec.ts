import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { api, expectAccessible } from './helpers';

test('notification channels refuse private addresses and mask what they keep', async ({ page }) => {
    await page.goto('/dashboard/settings');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expectAccessible(page);

    // a webhook into a private network is refused, so users cannot make the API call inside it
    await page.getByRole('group', { name: 'Channel type' }).getByRole('button', { name: 'Webhook' }).click();
    await page.getByLabel('Webhook address').fill('https://10.0.0.8/hook');
    await page.getByRole('button', { name: 'Add channel' }).click();
    const refusal = page.getByRole('alert').filter({ hasText: 'Could not add the channel' });
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText(/private|reserved/);

    // an email address is shown as is: it is where alerts go, not a secret
    await page.getByRole('group', { name: 'Channel type' }).getByRole('button', { name: 'Email' }).click();
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const address = `oncall-${stamp}@example.test`;
    await page.getByLabel('Address').fill(address);
    await page.getByLabel('Name').fill(`On-call mail ${stamp}`);
    await page.getByRole('button', { name: 'Add channel' }).click();
    await expect(page.getByText('Channel added')).toBeVisible();
    await expect(page.getByText(address)).toBeVisible();

    // a webhook URL often carries its own secret in the path, so only the host comes back
    const secret = `hook-${stamp}-s3cr3t`;
    await page.getByRole('group', { name: 'Channel type' }).getByRole('button', { name: 'Webhook' }).click();
    await page.getByLabel('Webhook address').fill(`https://example.com/${secret}`);
    await page.getByLabel('Name').fill(`Ops webhook ${stamp}`);
    await page.getByRole('button', { name: 'Add channel' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: `Ops webhook ${stamp}` })).toContainText('example.com/…');
    await expect(page.getByText(secret)).toHaveCount(0);
    const channels = await api<{ name: string; target: string }[]>(page, 'GET', '/notifications/channels');
    expect(JSON.stringify(channels.data)).not.toContain(secret);
});

test('agent instructions are saved and come back', async ({ page }) => {
    await page.goto('/dashboard/agents');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Cost', exact: true }).click();
    const text = `Flag anything above 80 percent of the budget. ${Date.now()}`;
    await page.getByLabel('Extra instructions').fill(text);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Agent saved')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Cost', exact: true }).click();
    await expect(page.getByLabel('Extra instructions')).toHaveValue(text);
});

test('the main pages have no serious accessibility problems', async ({ page }) => {
    for (const path of ['/dashboard', '/dashboard/deployments', '/dashboard/costs', '/dashboard/audit', '/dashboard/billing']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expectAccessible(page);
    }
});
