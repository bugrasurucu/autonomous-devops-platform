import { expect, test } from '@playwright/test';
import { expectAccessible } from './helpers';

test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('the landing page sends readers to the documentation on this site', async ({ page }) => {
        await page.goto('/');
        // the one link that leaves the site is the source code, in the footer
        const external = page.locator('a[href*="github.com"]');
        await expect(external).toHaveCount(1);
        await expect(external).toHaveText('Source code');

        await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Docs' }).click();
        await expect(page).toHaveURL(/\/docs$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Orbitron documentation' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    });

    test('every page renders, and every link between pages lands on a page and a heading that exist', async ({ page, request }) => {
        await page.goto('/docs');
        const routes = await page
            .getByRole('navigation', { name: 'Documentation pages' })
            .getByRole('link')
            .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
        expect(routes.length).toBeGreaterThanOrEqual(12);

        for (const route of routes) {
            await page.goto(route);
            await expect(page.locator('article h1')).toBeVisible();
            const hrefs = await page.locator('article a[href^="/docs"]').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
            for (const href of new Set(hrefs)) {
                const [path, hash] = href.split('#');
                const res = await request.get(path);
                expect(res.status(), `${href} on ${route}`).toBe(200);
                if (hash) expect(await res.text(), `${href} on ${route}`).toContain(`id="${hash}"`);
            }
        }
    });

    test('a page that does not exist is a 404', async ({ request }) => {
        expect((await request.get('/docs/nothing-here')).status()).toBe(404);
    });

    test('diagrams are drawn on the server and the pages pass the accessibility scan', async ({ page }) => {
        await page.goto('/docs/architecture');
        await expect(page.locator('.dx-diagram svg[role="img"]')).toHaveCount(3);
        await expect(page.locator('pre:has-text("flowchart")')).toHaveCount(0);
        for (const route of ['/docs', '/docs/getting-started', '/docs/architecture', '/docs/self-hosting']) {
            await page.goto(route);
            await expectAccessible(page);
        }
    });

    test('on a phone the page list folds into one control', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto('/docs/pipeline');
        const pagesControl = page.locator('details.dx-mobile-nav');
        await expect(pagesControl.locator('summary')).toContainText('The pipeline');
        await pagesControl.locator('summary').click();
        await pagesControl.getByRole('link', { name: 'Configuration' }).click();
        await expect(page).toHaveURL(/\/docs\/configuration$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Configuration' })).toBeVisible();
        await expectAccessible(page);
    });
});

test('the console links to the documentation', async ({ page }) => {
    await page.goto('/dashboard');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Documentation' }).click();
    await expect(page).toHaveURL(/\/docs$/);
});
