import { defineConfig, devices } from '@playwright/test';
import { WEB, servers } from './servers';

/**
 * Browser tests of the web console against the real API and a real PostgreSQL (see servers.ts).
 * No runner and no model key: those stages say NOT RUN. The full release with a runner has its own
 * configuration, playwright.release.config.ts.
 */
export default defineConfig({
    testDir: './tests',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
    use: {
        baseURL: WEB,
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
    projects: [
        { name: 'setup', testMatch: /account\.setup\.ts/ },
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'], storageState: '.auth/user.json' },
            dependencies: ['setup'],
        },
    ],
    webServer: servers(),
});
