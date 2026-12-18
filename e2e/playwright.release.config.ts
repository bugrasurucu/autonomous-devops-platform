import { defineConfig, devices } from '@playwright/test';
import { WEB, servers } from './servers';

/**
 * One full release from the browser, with a runner on real Docker: analysis, the generated bundle, scans on
 * the runner, the image build, the container and its HTTP probe. Start the runner first (CONTRIBUTING.md, Checks);
 * RUNNER_TOKEN must match it. The release downloads examples/node-service of this repository from GitHub at
 * E2E_REF (default main), so the folder must be pushed. GITHUB_READ_TOKEN, when set, raises GitHub's limit
 * of 60 requests an hour.
 */
const RUNNER_TOKEN = process.env.RUNNER_TOKEN ?? '';
if (RUNNER_TOKEN.length < 16) throw new Error('Set RUNNER_TOKEN to the token of a running runner (16 or more characters)');

export default defineConfig({
    testDir: '.',
    forbidOnly: !!process.env.CI,
    // a release takes minutes; a failure is investigated from the trace rather than retried
    retries: 0,
    timeout: 12 * 60_000,
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
    use: {
        baseURL: WEB,
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
    projects: [
        { name: 'setup', testMatch: /tests[\\/]account\.setup\.ts/ },
        {
            name: 'release',
            testMatch: /release[\\/].*\.spec\.ts/,
            use: { ...devices['Desktop Chrome'], storageState: '.auth/user.json' },
            dependencies: ['setup'],
        },
    ],
    webServer: servers({
        RUNNER_URL: process.env.RUNNER_URL ?? 'http://127.0.0.1:4600',
        RUNNER_TOKEN,
        GITHUB_READ_TOKEN: process.env.GITHUB_READ_TOKEN ?? '',
    }),
});
