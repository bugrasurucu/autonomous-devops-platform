import { PrismaService } from '../../src/prisma/prisma.service';

export async function createPrisma(): Promise<PrismaService> {
    const prisma = new PrismaService();
    await prisma.$connect();
    return prisma;
}

/** Wipes every table so each test file starts from a known state. */
export async function resetDatabase(prisma: PrismaService) {
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    if (tables.length === 0) return;
    const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
