import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7 no longer reads .env on its own. Locally the CLI takes DATABASE_URL from backend/.env;
// in containers and CI it is already in the environment and wins.
if (!process.env.DATABASE_URL && existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
    schema: 'prisma/schema.prisma',
    migrations: { path: 'prisma/migrations' },
    // empty is fine for `prisma generate`, which needs no database
    datasource: { url: process.env.DATABASE_URL ?? '' },
});
