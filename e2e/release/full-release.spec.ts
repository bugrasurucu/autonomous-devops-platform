import { expect, test } from '@playwright/test';
import { api, expectAccessible } from '../tests/helpers';

/**
 * A folder of a public repository, deployed from the console: it is analyzed, its generated Dockerfile and
 * manifests are scanned on the runner, the image is built and run, and the app answers. Nothing goes to a cloud
 * account. The example service lives in this repository, in examples/node-service.
 */
const REPO = process.env.E2E_REPO || 'bugrasurucu/autonomous-devops-platform';
const REF = process.env.E2E_REF || 'main';
const DIRECTORY = 'examples/node-service';

test('a folder of a public repository is analyzed, scanned, built, run and answers', async ({ page, request }) => {
    await page.goto('/dashboard/deployments/new');
    await page.getByLabel('Repository', { exact: true }).fill(REPO);
    await page.getByLabel('Branch, tag or commit').fill(REF);
    await page.getByLabel('Directory').fill(DIRECTORY);
    // the Kubernetes target writes manifests rather than OpenTofu, so validating it downloads no provider
    const kubernetes = page.getByRole('button', { name: /^Kubernetes/ });
    await kubernetes.click();
    await expect(kubernetes).toHaveAttribute('aria-pressed', 'true');
    // staging is the default and goes straight through; production would wait for an approval
    await page.getByRole('button', { name: 'Start the pipeline' }).click();
    await expect(page).toHaveURL(/\/dashboard\/deployments\/dep-/);
    const deployId = new URL(page.url()).pathname.split('/').pop()!;

    let deleted = false;
    try {
        await expect(page.getByText(`/${DIRECTORY}`).first()).toBeVisible();
        const open = page.getByRole('link', { name: 'Open the app' });
        await expect(open).toBeVisible({ timeout: 10 * 60_000 });

        const ledger = page.locator('ol.ledger > li');
        const stage = (title: string) => ledger.filter({ hasText: title });
        const analysis = stage('Analyze repository');
        await expect(analysis).toContainText('passed');
        await expect(analysis).toContainText('port 3000');
        await analysis.locator('.ledger-row').click();
        await expect(analysis.locator('.check')).toContainText(`${REPO}/${DIRECTORY}@`);
        await expect(stage('Generate bundle')).toContainText('passed');

        // the scans ran on the runner: each one has a result, none says it did not run
        const scans = stage('Validate and scan');
        await scans.locator('.ledger-row').click();
        await expect(scans.locator('.check', { hasText: 'hadolint' }).locator('.stamp')).toHaveText('passed');
        await expect(scans.locator('.check', { hasText: 'checkov' }).locator('.stamp')).toHaveText(/passed|findings/);
        await expect(scans.locator('.check .stamp', { hasText: 'not run' })).toHaveCount(0);

        await expect(stage('Approval')).toContainText('not required for staging');
        await expect(stage('Build, run and probe')).toContainText('passed');

        const release = page.locator('section.panel', { has: page.getByRole('heading', { name: 'Release', exact: true }) });
        await expect(release.locator('.stamp').first()).toHaveText('answering');
        await expect(release).toContainText('generated');

        // the address the console shows is the app itself
        const url = await open.getAttribute('href');
        expect(url).toMatch(/^http:\/\/localhost:\d+$/);
        const res = await request.get(url!);
        expect(res.status()).toBe(200);
        expect(await res.json()).toMatchObject({ service: 'orbitron-example' });
        await expectAccessible(page);

        // deleting the deployment removes the container, and the app stops answering
        await page.getByRole('button', { name: 'Delete deployment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(page).toHaveURL(/\/dashboard\/deployments$/);
        deleted = true;
        await expect
            .poll(async () => (await request.get(url!, { timeout: 5_000 }).catch(() => null))?.status() ?? 'refused', { timeout: 30_000 })
            .toBe('refused');
    } finally {
        // a failed run still removes what it started, so the runner's host is left as it was
        if (!deleted) await api(page, 'DELETE', `/deployments/${deployId}`).catch(() => undefined);
    }
});
