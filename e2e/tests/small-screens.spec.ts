import { expect, test, type Page } from '@playwright/test';

// a phone held upright
test.use({ viewport: { width: 375, height: 812 } });

/** Fails when the page scrolls sideways, and names the outermost elements that stick out past the screen. */
async function expectFitsTheScreen(page: Page) {
    // the page has drawn: the sign-in page's first heading sits in a panel hidden on phones, so any visible one will do
    await expect(page.locator('h1:visible, h2:visible').first()).toBeVisible();
    const fit = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const sticksOut = (el: Element) => el.getBoundingClientRect().right > width + 1;
        const wide = [...document.querySelectorAll('body *')]
            .filter((el) => sticksOut(el) && !(el.parentElement && sticksOut(el.parentElement)))
            .slice(0, 5)
            .map((el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}`);
        return { scrollWidth: document.documentElement.scrollWidth, width, wide };
    });
    expect(fit.scrollWidth, `${page.url()} scrolls sideways; sticking out: ${fit.wide.join(', ')}`).toBeLessThanOrEqual(fit.width);
}

test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    for (const path of ['/', '/login', '/docs', '/docs/self-hosting']) {
        test(`${path} fits a phone screen`, async ({ page }) => {
            await page.goto(path);
            await expectFitsTheScreen(page);
        });
    }
});

for (const path of [
    '/dashboard',
    '/dashboard/deployments',
    '/dashboard/deployments/new',
    '/dashboard/incidents',
    '/dashboard/agents',
    '/dashboard/costs',
    '/dashboard/settings',
    '/dashboard/billing',
    '/dashboard/audit',
]) {
    test(`${path} fits a phone screen`, async ({ page }) => {
        await page.goto(path);
        await expectFitsTheScreen(page);
    });
}

test('the top bar keeps the live status for screen readers on a phone', async ({ page }) => {
    await page.goto('/dashboard');
    const status = page.locator('.topbar .hide-sm');
    await expect(status).toHaveText(/Live|Offline/);
    // too narrow for the word next to the search and theme buttons: it is hidden from sight, not from assistive technology
    const box = await status.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(1);
});
