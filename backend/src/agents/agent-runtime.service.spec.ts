import { AgentRuntimeService } from './agent-runtime.service';
import { toolByName } from './tools';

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
        const svc = new AgentRuntimeService(prisma, llm, tokenBudget, tenants, {} as any, { emit: jest.fn() } as any, {} as any);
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

describe('AgentRuntimeService.runTask', () => {
    it('asks the model for JSON replies and finishes on an answer', async () => {
        const prisma: any = {
            agentConfig: { findUnique: jest.fn(async () => null) },
            agentExecution: {
                create: jest.fn(async () => ({ id: 'exec-1' })),
                update: jest.fn(async ({ data }: any) => ({ id: 'exec-1', ...data })),
            },
            deployment: { findFirst: jest.fn(async () => null) },
        };
        const replies = ['{"thought": "look first", "tool": "not.a.tool", "input": {}}', '{"thought": "done", "answer": "Azure is cheapest."}'];
        const llm: any = {
            modelFor: jest.fn(async () => ({ model: 'gemini-3.5-flash-lite', keys: { gemini: 'k' } })),
            complete: jest.fn(async () => ({ provider: 'gemini', model: 'gemini-3.5-flash-lite', inputTokens: 10, outputTokens: 5, text: replies.shift() })),
        };
        const tokenBudget: any = { checkBudget: jest.fn(async () => undefined), recordUsage: jest.fn(async () => undefined) };
        const tenants: any = { getOrCreateOrgForUser: jest.fn(async () => ({ id: 'org-1' })) };
        const github: any = { getRepoToken: jest.fn(async () => null) };
        const svc = new AgentRuntimeService(prisma, llm, tokenBudget, tenants, github, { emit: jest.fn() } as any, {} as any);

        const run: any = await svc.runTask('user-1', 'finops-agent', 'Which cloud is cheapest?');
        // JSON mode: without it Gemini 3 answers with a native function call and no text (MALFORMED_FUNCTION_CALL)
        expect(llm.complete.mock.calls.every((c: any[]) => c[0].json === true)).toBe(true);
        expect(run.status).toBe('completed');
        expect(run.result).toBe('Azure is cheapest.');
        const steps = JSON.parse(run.steps);
        expect(steps[0].error).toBe("not.a.tool is not one of this agent's tools");
        expect(steps[1].answer).toBe('Azure is cheapest.');
    });

    it("hides the values of an app's variables in the logs a model reads", async () => {
        const hide = jest.fn(async (_id: string, text: string) => text.replaceAll('hunter2', '[DB_PASSWORD]'));
        const ctx: any = { runtime: { logs: async () => ['connecting', 'password hunter2 refused'] }, variables: { hide } };
        const out = await toolByName('release.logs').run({}, ctx, { id: 'd-1', release: { container: 'orbitron-live-x' } });
        expect(out).toEqual({ lines: ['connecting', 'password [DB_PASSWORD] refused'] });
        expect(hide).toHaveBeenCalledWith('d-1', expect.any(String));
    });
});
