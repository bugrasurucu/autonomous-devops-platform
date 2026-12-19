import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

/** The `schema` parameter of a Prisma-style database URL. node-postgres ignores it, so it is handed to the adapter. */
export function schemaOf(url: string | undefined): string | undefined {
    if (!url) return undefined;
    try {
        return new URL(url).searchParams.get('schema') || undefined;
    } catch {
        return undefined;
    }
}

/** Prisma 7 talks to Postgres through node-postgres (the pg driver adapter) instead of a bundled query engine. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
    constructor() {
        const url = process.env.DATABASE_URL;
        const schema = schemaOf(url);
        // node-postgres waits for a connection without limit by default; Prisma 6 gave up after 5 seconds, and so does this
        super({ adapter: new PrismaPg({ connectionString: url, connectionTimeoutMillis: 5_000 }, schema ? { schema } : undefined) });
    }

    async onModuleInit() {
        // with a driver adapter $connect opens no connection, so a first query makes an unreachable database stop the start
        await this.$queryRaw`SELECT 1`;
    }

    async onModuleDestroy() {
        await this.$disconnect();
    }
}
