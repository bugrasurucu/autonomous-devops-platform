import type { PlaywrightTestConfig } from '@playwright/test';

/**
 * The API and the web console the browser tests run against: the built apps, a real PostgreSQL in
 * E2E_DATABASE_URL, and the web console built with BACKEND_URL=http://127.0.0.1:3101. The API applies the
 * migrations itself before it starts.
 */
export const API_PORT = 3101;
export const WEB_PORT = 3100;
export const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgresql://test:test@127.0.0.1:55433/orbitron_e2e';

/** `apiEnv` adds to or overrides the API's settings, for example to give it a runner. */
export function servers(apiEnv: Record<string, string> = {}): PlaywrightTestConfig['webServer'] {
    return [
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
                ...apiEnv,
            },
        },
        {
            command: `npx next start -p ${WEB_PORT} -H 127.0.0.1`,
            cwd: '../frontend',
            url: WEB,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
    ];
}
