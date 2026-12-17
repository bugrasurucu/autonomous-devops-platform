import { TokenBudgetService } from '../../src/token-budget/token-budget.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

describe('token usage breakdown + hourly timeline (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let svc: TokenBudgetService;
    let orgA: string;
    let orgB: string;
    const hour = 3_600_000;

    const addUsage = (orgId: string, agentId: string, tokens: number, hoursAgo: number) =>
        prisma.tokenUsage.create({
            data: {
                orgId,
                agentId,
                taskType: 'iac_generation',
                model: 'gemini-2.5-flash',
                inputTokens: tokens - 100,
                outputTokens: 100,
                costUsd: 0.001,
                createdAt: new Date(Date.now() - hoursAgo * hour - 60_000),
            },
        });

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        svc = new TokenBudgetService(prisma);
        orgA = (await prisma.organization.create({ data: { name: 'A', slug: uniq('a'), k8sNamespace: uniq('na') } })).id;
        orgB = (await prisma.organization.create({ data: { name: 'B', slug: uniq('b'), k8sNamespace: uniq('nb') } })).id;
        await addUsage(orgA, 'infra-agent', 1000, 1);
        await addUsage(orgA, 'sre-agent', 500, 1);
        await addUsage(orgA, 'infra-agent', 700, 4);
        await addUsage(orgA, 'infra-agent', 9999, 30); // outside the 12h window
        await addUsage(orgB, 'infra-agent', 123456, 1); // another tenant
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('returns a zero-filled 12-hour timeline, oldest first, with real totals', async () => {
        const res = await svc.getUsageBreakdown(orgA);
        expect(res.timeline).toHaveLength(12);
        const times = res.timeline.map((b) => Date.parse(b.bucket));
        expect([...times].sort((a, b) => a - b)).toEqual(times);

        const total = res.timeline.reduce((n, b) => n + b.tokens, 0);
        expect(total).toBe(1000 + 500 + 700); // 30h-old row excluded, other tenant excluded
        expect(res.timeline.filter((b) => b.tokens === 0).length).toBeGreaterThanOrEqual(9);
    });

    it('is isolated per organization', async () => {
        const a = await svc.getUsageBreakdown(orgA);
        const b = await svc.getUsageBreakdown(orgB);
        expect(a.timeline.reduce((n, x) => n + x.tokens, 0)).not.toBe(b.timeline.reduce((n, x) => n + x.tokens, 0));
        expect(b.timeline.reduce((n, x) => n + x.tokens, 0)).toBe(123456);
        expect(a.byAgent.map((x) => x.agentId).sort()).toEqual(['infra-agent', 'sre-agent']);
    });
});
