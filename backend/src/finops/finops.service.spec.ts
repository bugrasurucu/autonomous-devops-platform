import { FinopsService } from './finops.service';

const dep = (over: Record<string, unknown>, cost: Record<string, unknown> | null = {}) => ({
    deployId: 'd',
    provider: 'aws',
    status: 'success',
    budget: 0,
    ...over,
    costReport: cost && {
        monthlyUsd: 10.004,
        withinBudget: null,
        lines: [{ source: 'live' }, { source: 'estimate' }],
        excluded: [],
        generatedAt: 'now',
        ...cost,
    },
});

describe('FinopsService', () => {
    it('plans the cost of released deployments only, and flags every budget overrun', async () => {
        const rows = [
            dep({ deployId: 'a' }),
            dep({ deployId: 'b', provider: 'azure' }, { monthlyUsd: 20 }),
            dep({ deployId: 'c', status: 'awaiting_approval' }, { monthlyUsd: 500, withinBudget: false }),
            dep({ deployId: 'e', status: 'failed' }, null),
        ];
        const prisma = {
            deployment: { findMany: jest.fn(() => Promise.resolve(rows)) },
            tokenUsage: { aggregate: jest.fn(() => Promise.resolve({ _sum: { inputTokens: 3, outputTokens: 4, costUsd: null } })) },
        };
        const tenants = { getOrCreateOrgForUser: () => Promise.resolve({ id: 'o1', monthlyTokenBudget: 9 }) };
        const o = await new FinopsService(prisma as any, tenants as any).overview('u1');

        expect(prisma.deployment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1' } }));
        expect(o.plannedMonthlyUsd).toBe(30);
        expect(o.byProvider).toEqual([
            { provider: 'aws', deployments: 1, monthlyUsd: 10 },
            { provider: 'azure', deployments: 1, monthlyUsd: 20 },
        ]);
        expect(o.overBudget).toBe(1);
        expect(o.deployments.map((d) => d.deployId)).toEqual(['a', 'b', 'c']);
        expect(o.deployments[0].liveLines).toBe(1);
        expect(o.agents).toEqual({ tokens: 7, costUsd: 0, budgetTokens: 9 });
    });
});
