import { AgentRuntimeService } from './agent-runtime.service';

describe('AgentRuntimeService.review', () => {
    const make = (answer: Record<string, unknown>) => {
        const prisma: any = {
            agentConfig: { findUnique: jest.fn(async () => null) },
            agentExecution: { create: jest.fn(async () => ({ id: 'exec-1' })) },
        };
        const llm: any = {
            modelFor: jest.fn(async () => ({ model: 'gemini-3.5-flash', keys: { gemini: 'k' } })),
            complete: jest.fn(async () => ({ provider: 'gemini', inputTokens: 10, outputTokens: 5, ...answer })),
        };
        const tokenBudget: any = { checkBudget: jest.fn(async () => undefined), recordUsage: jest.fn(async () => undefined) };
        const tenants: any = { getOrCreateOrgForUser: jest.fn(async () => ({ id: 'org-1' })) };
        const svc = new AgentRuntimeService(prisma, llm, tokenBudget, tenants, {} as any, { emit: jest.fn() } as any);
        return { svc, llm, tokenBudget };
    };

    it("offers the provider's quickest model as a fallback and says when it wrote the review", async () => {
        const { svc, llm, tokenBudget } = make({
            text: ' Looks fine. ',
            model: 'gemini-3.5-flash-lite',
            fallbackFrom: { model: 'gemini-3.5-flash', reason: 'timed out', error: 'Gemini could not be reached: timed out' },
        });
        const r = await svc.review('user-1', 'finops-agent', 'Review the cost', 'facts');
        expect(llm.complete.mock.calls[0][0]).toMatchObject({ model: 'gemini-3.5-flash', fallbackModel: 'gemini-3.5-flash-lite', timeoutMs: 45_000 });
        expect(r).toMatchObject({
            model: 'gemini-3.5-flash-lite',
            text: 'Looks fine.',
            note: 'gemini-3.5-flash did not answer (timed out), so gemini-3.5-flash-lite reviewed instead',
        });
        // the tokens are recorded against the model that used them
        expect(tokenBudget.recordUsage.mock.calls[0][3]).toEqual({ model: 'gemini-3.5-flash-lite', inputTokens: 10, outputTokens: 5 });
    });

    it('adds no note when the chosen model answered', async () => {
        const { svc } = make({ text: 'ok', model: 'gemini-3.5-flash' });
        const r = await svc.review('user-1', 'finops-agent', 'Review the cost', 'facts');
        expect(r.note).toBeUndefined();
        expect(r.model).toBe('gemini-3.5-flash');
    });
});
