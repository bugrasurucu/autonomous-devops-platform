import { ForbiddenException } from '@nestjs/common';
import { TokenBudgetService } from './token-budget.service';

function setup({ used = 0, budget = 1000, rows = [] as any[], org = true } = {}) {
    const prisma = {
        organization: { findUnique: jest.fn(() => Promise.resolve(org ? { id: 'o1', monthlyTokenBudget: budget } : null)) },
        tokenUsage: {
            aggregate: jest.fn(() => Promise.resolve({ _sum: { inputTokens: used || null, outputTokens: null, costUsd: null } })),
            groupBy: jest.fn(() => Promise.resolve([])),
            findMany: jest.fn(() => Promise.resolve(rows)),
            create: jest.fn(({ data }) => Promise.resolve(data)),
        },
    };
    return { svc: new TokenBudgetService(prisma as any), prisma };
}

describe('TokenBudgetService', () => {
    const env = process.env.MODEL_PRICES;
    afterEach(() => {
        if (env === undefined) delete process.env.MODEL_PRICES;
        else process.env.MODEL_PRICES = env;
        jest.useRealTimers();
    });

    it('allows a call that lands exactly on the budget and refuses the next token', async () => {
        const { svc } = setup({ used: 900 });
        await expect(svc.checkBudget('o1', 100)).resolves.toBeUndefined();
        await expect(svc.checkBudget('o1', 101)).rejects.toThrow('Monthly token quota exceeded (900/1000)');
        await expect(setup({ org: false }).svc.checkBudget('o1', 1)).rejects.toThrow(ForbiddenException);
    });

    it('records the tokens of a model without a known price at no cost', async () => {
        delete process.env.MODEL_PRICES;
        const { svc } = setup();
        await expect(svc.recordUsage('o1', 'sre', 'analysis', { model: 'ollama:x', inputTokens: 5, outputTokens: 7 })).resolves.toMatchObject({
            inputTokens: 5,
            outputTokens: 7,
            costUsd: 0,
        });
    });

    it('puts usage in its hour of a gap-free twelve-hour timeline', async () => {
        jest.useFakeTimers({ now: new Date('2026-12-22T10:30:00Z') });
        const at = (t: string, n: number) => ({ createdAt: new Date(t), inputTokens: n, outputTokens: 1 });
        const { svc } = setup({ rows: [at('2026-12-22T10:01:00Z', 1), at('2026-12-22T10:29:00Z', 2), at('2026-12-21T23:00:00Z', 4)] });
        const { timeline } = await svc.getUsageBreakdown('o1');
        expect(timeline).toHaveLength(12);
        expect(timeline[0]).toEqual({ bucket: '2026-12-21T23:00:00.000Z', tokens: 5 });
        expect(timeline[11]).toEqual({ bucket: '2026-12-22T10:00:00.000Z', tokens: 5 });
        expect(timeline.slice(1, 11).every((b) => b.tokens === 0)).toBe(true);
    });
});
