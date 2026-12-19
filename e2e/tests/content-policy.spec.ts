import { expect, test, type Page } from '@playwright/test';
import { DASHBOARD_PAGES, PUBLIC_PAGES } from './helpers';

// note every resource the page's content policy blocks, from before the page's own scripts run
test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const seen: string[] = [];
        (window as unknown as { blocked: string[] }).blocked = seen;
        document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.effectiveDirective} ${e.blockedURI}`));
    });
});

async function expectNothingBlocked(page: Page, path: string) {
    const res = await page.goto(path);
    const policy = res?.headers()['content-security-policy'] ?? '';
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    await expect(page.locator('h1:visible, h2:visible').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked)).toEqual([]);
}

test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    for (const path of PUBLIC_PAGES) {
        test(`${path} loads nothing its content policy blocks`, async ({ page }) => {
            await expectNothingBlocked(page, path);
        });
    }
});

for (const path of DASHBOARD_PAGES) {
    test(`${path} loads nothing its content policy blocks`, async ({ page }) => {
        await expectNothingBlocked(page, path);
    });
}

test('the live connection opens under the content policy', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.locator('.topbar .status-dot.active')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked)).toEqual([]);
});

test.describe('the policy itself', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('refuses a script and a connection to another host', async ({ page }) => {
        await page.goto('/');
        await page.evaluate(() => {
            const s = document.createElement('script');
            s.src = 'https://cdn.example.test/tracker.js';
            document.head.append(s);
            void fetch('https://collect.example.test/beacon').catch(() => undefined);
        });
        await expect
            .poll(() => page.evaluate(() => (window as unknown as { blocked: string[] }).blocked))
            .toEqual(expect.arrayContaining(['script-src-elem https://cdn.example.test/tracker.js', 'connect-src https://collect.example.test/beacon']));
    });
});
