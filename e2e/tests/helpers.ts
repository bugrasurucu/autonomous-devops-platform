import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

export const PASSWORD = 'e2e-password-0000';

/** Pages anyone can open, and the dashboard's pages, for checks that visit them all. */
export const PUBLIC_PAGES = ['/', '/login', '/docs', '/docs/self-hosting'];
export const DASHBOARD_PAGES = [
    '/dashboard',
    '/dashboard/deployments',
    '/dashboard/deployments/new',
    '/dashboard/incidents',
    '/dashboard/agents',
    '/dashboard/costs',
    '/dashboard/settings',
    '/dashboard/billing',
    '/dashboard/audit',
];

/** A fresh address per call, so runs never collide with earlier accounts in the same database. */
export function uniqueEmail(tag: string) {
    return `${tag}-${Date.now()}-${randomUUID().slice(0, 8)}@example.test`;
}

export async function register(page: Page, email: string, name = 'Test Person') {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.getByLabel('Name').fill(name);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
}

/** Calls the API as the signed-in user of this page, with the session the console keeps. */
export async function api<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const res = await page.request.fetch(`/api${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        data: body,
    });
    const text = await res.text();
    return { status: res.status(), data: (text ? JSON.parse(text) : null) as T };
}

/**
 * Fails on serious or critical WCAG A/AA problems; minor ones are left to review. Toasts are left out: they fade in,
 * and live events from other tests on the shared account can show one mid-animation.
 */
export async function expectAccessible(page: Page) {
    // colours are measured as they end up: an entrance animation caught halfway reads as low contrast.
    // Animations that never end (a live indicator) are left running
    await page.waitForFunction(
        () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
        undefined,
        { timeout: 15_000 },
    );
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('.toasts').analyze();
    const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(
        serious.flatMap((v) =>
            v.nodes.slice(0, 4).map((n) => {
                const d = n.any[0]?.data as { fgColor?: string; bgColor?: string; contrastRatio?: number } | undefined;
                const colours = d?.fgColor ? ` ${d.fgColor} on ${d.bgColor} = ${d.contrastRatio}` : '';
                return `${v.id}: ${n.target.join(' ')}${colours}`;
            }),
        ),
        `accessibility problems on ${page.url()}`,
    ).toEqual([]);
}
