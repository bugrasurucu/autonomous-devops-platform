import { expect, test } from '@playwright/test';
import { expectAccessible } from './helpers';

test('an Alertmanager alert opens an incident and its resolution closes it', async ({ page, request }) => {
    await page.goto('/dashboard/incidents');
    await expectAccessible(page);

    const hook = await page.getByLabel('Webhook address').inputValue();
    expect(hook).toMatch(/\/api\/incidents\/hooks\/alertmanager\/[\w-]+\.[\w-]+$/);
    const path = new URL(hook).pathname;
    const alertname = `CheckoutLatencyHigh${Date.now()}`;
    const alert = (status: 'firing' | 'resolved') => ({
        version: '4',
        status,
        alerts: [{ status, labels: { alertname, severity: 'high' }, annotations: { summary: 'p95 above 2 s for 10 minutes' }, fingerprint: alertname }],
    });

    const fired = await request.post(path, { data: alert('firing') });
    expect(fired.status()).toBe(202);
    await page.reload();
    await expect(page.getByText(alertname)).toBeVisible();

    const resolved = await request.post(path, { data: alert('resolved') });
    expect(resolved.status()).toBe(202);
    await page.reload();
    await page
        .getByRole('tab', { name: 'Resolved' })
        .or(page.getByRole('button', { name: 'Resolved', exact: true }))
        .click();
    await expect(page.getByText(alertname)).toBeVisible();

    // a guessed token gets nothing
    const forged = await request.post(path.replace(/\.[\w-]+$/, '.forged'), { data: alert('firing') });
    expect(forged.status()).toBe(404);
});
