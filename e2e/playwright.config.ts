import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the web console against the real API and a real PostgreSQL.
 *
 * Expects built apps (`npm --prefix backend run build`, and the web console built with
 * BACKEND_URL=http://127.0.0.1:3101) and an empty database in E2E_DATABASE_URL. The API applies
 * the migrations itself before it starts. No runner and no model key: those stages say NOT RUN.
 */
const API_PORT = 3101;
const WEB_PORT = 3100;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgresql://test:test@127.0.0.1:55433/orbitron_e2e';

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
    webServer: [
        {
            command: 'npx prisma migrate deploy && node dist/main',
            cwd: '../backend',
            url: `http://127.0.0.1:${API_PORT}/api/health`,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            env: {
                NODE_ENV: 'production',
                PORT: String(API_PORT),
                DATABASE_URL,
                JWT_SECRET: 'e2e-jwt-secret-that-is-long-enough-0123456789',
                ENCRYPTION_KEY: 'e2e-encryption-key-that-is-long-enough-012345',
                FRONTEND_URL: `${WEB},http://localhost:${WEB_PORT}`,
                ALLOW_SELF_SERVICE_PLAN_CHANGE: 'true',
                WATCH_RELEASES: 'off',
                SIGNALS_ENABLED: 'false',
            },
        },
        {
            command: `npx next start -p ${WEB_PORT} -H 127.0.0.1`,
            cwd: '../frontend',
            url: WEB,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
    ],
});
