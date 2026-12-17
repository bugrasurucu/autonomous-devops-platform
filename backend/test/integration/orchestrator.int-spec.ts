import { DeploymentsService } from '../../src/deployments/deployments.service';
import { TokenBudgetService } from '../../src/token-budget/token-budget.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

const STAGES = ['bootstrap-agent', 'infra-agent', 'finops-agent', 'pipeline-agent', 'sre-agent'];

/**
 * The orchestrator's run loop against a real PostgreSQL database.
 * Only the LLM/agent execution (AgentsService) is stubbed; persistence, stage state,
 * cancellation, FinOps gating and failure handling are the real code paths.
 */
describe('deployment orchestrator run loop (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let svc: DeploymentsService;
    let userId: string;
    let events: Array<{ name: string; payload: any }>;
    let executeAgent: jest.Mock;
    let setAgentStatus: jest.Mock;

    const okResult = (agentId: string, extra: Record<string, unknown> = {}) => ({
        executionId: `exec-${agentId}`,
        model: 'gemini-2.5-flash',
        status: 'completed',
        result: `${agentId} finished`,
        toolCalls: [],
        usage: { model: 'gemini-2.5-flash', inputTokens: 100, outputTokens: 50 },
        ...extra,
    });

    async function startDeployment(config: Record<string, unknown> = {}) {
        const deployId = uniq('DEP');
        const nodes = STAGES.map((id) => ({ id, label: id, status: 'pending' }));
        await prisma.deployment.create({
            data: { userId, deployId, projectName: 'orch-app', status: 'running', stages: JSON.stringify(nodes) },
        });
        await (svc as any).runOrchestration(userId, deployId, nodes, {
            projectName: 'orch-app',
            region: 'us-east-1',
            environment: 'production',
            budget: 500,
            ...config,
        });
        return { deployId, row: await prisma.deployment.findUniqueOrThrow({ where: { deployId } }) };
    }

    const stageStatuses = (row: { stages: any }) =>
        (JSON.parse(row.stages as string) as Array<{ id: string; status: string }>).map((n) => n.status);

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        userId = (await prisma.user.create({ data: { email: `${uniq('orch')}@t.test`, passwordHash: 'x', name: 'Orch' } })).id;
    });

    beforeEach(() => {
        events = [];
        executeAgent = jest.fn(async (_u: string, agentId: string) => okResult(agentId));
        setAgentStatus = jest.fn();
        svc = new DeploymentsService(
            prisma,
            { executeAgent, setAgentStatus } as any,
            {} as any,
            new TokenBudgetService(prisma),
            {} as any,
            { emit: (name: string, payload: any) => events.push({ name, payload }) } as any,
        );
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('runs all five stages in order and persists a successful deployment', async () => {
        const { row } = await startDeployment();
        expect(executeAgent.mock.calls.map((c) => c[1])).toEqual(STAGES);
        expect(row.status).toBe('success');
        expect(stageStatuses(row)).toEqual(Array(5).fill('completed'));
        expect(row.completedAt).not.toBeNull();
        expect(row.cost).toBeGreaterThan(0);
        expect(events.some((e) => e.name === 'deploy.success')).toBe(true);
    });

    it('passes completed-stage output to the next stage', async () => {
        await startDeployment();
        const infraTask: string = executeAgent.mock.calls[1][2].task;
        expect(infraTask).toContain('Previous stages context');
        expect(infraTask).toContain('bootstrap-agent finished');
    });

    it('marks the deployment failed, blocks later stages and reports the failure when a stage throws', async () => {
        executeAgent.mockImplementation(async (_u: string, agentId: string) => {
            if (agentId === 'infra-agent') throw new Error('terraform exploded');
            return okResult(agentId);
        });
        const { row } = await startDeployment();
        expect(row.status).toBe('failed');
        expect(stageStatuses(row)).toEqual(['completed', 'failed', 'blocked', 'blocked', 'blocked']);
        expect(row.cost).toBe(0); // a failed deployment never reports infra cost
        expect(executeAgent).toHaveBeenCalledTimes(2);
        expect(setAgentStatus).toHaveBeenCalledWith(userId, 'infra-agent', 'error');
        expect(events.some((e) => e.name === 'deploy.failed')).toBe(true);
        expect(events.some((e) => e.name === 'deploy.success')).toBe(false);
    });

    it('stops at the FinOps gate when the budget is below the provider baseline', async () => {
        const { row } = await startDeployment({ budget: 10 });
        expect(row.status).toBe('failed');
        expect(stageStatuses(row)).toEqual(['completed', 'completed', 'failed', 'blocked', 'blocked']);
        expect(executeAgent.mock.calls.map((c) => c[1])).toEqual(['bootstrap-agent', 'infra-agent', 'finops-agent']);
    });

    it('stops at the FinOps gate when the agent output says BLOCKED', async () => {
        executeAgent.mockImplementation(async (_u: string, agentId: string) =>
            okResult(agentId, agentId === 'finops-agent' ? { result: 'Decision: BLOCKED — over budget' } : {}),
        );
        const { row } = await startDeployment();
        expect(row.status).toBe('failed');
        expect(stageStatuses(row)).toEqual(['completed', 'completed', 'failed', 'blocked', 'blocked']);
    });

    it('honours a cancellation made while a stage is running and does not overwrite it with success', async () => {
        executeAgent.mockImplementation(async (_u: string, agentId: string) => {
            if (agentId === 'infra-agent') {
                const dep = await prisma.deployment.findFirstOrThrow({ where: { userId, status: 'running' } });
                await prisma.deployment.update({ where: { id: dep.id }, data: { status: 'cancelled' } });
            }
            return okResult(agentId);
        });
        const { row } = await startDeployment();
        expect(row.status).toBe('cancelled');
        expect(executeAgent.mock.calls.map((c) => c[1])).toEqual(['bootstrap-agent', 'infra-agent']);
        expect(stageStatuses(row).slice(2)).toEqual(['blocked', 'blocked', 'blocked']);
        expect(events.some((e) => e.name === 'deploy.success')).toBe(false);
    });

    it('treats a skipped agent as completed without running the FinOps gate on it', async () => {
        executeAgent.mockImplementation(async (_u: string, agentId: string) =>
            okResult(agentId, agentId === 'sre-agent' ? { status: 'skipped', result: 'no tools needed' } : {}),
        );
        const { row } = await startDeployment();
        expect(row.status).toBe('success');
        expect(stageStatuses(row)[4]).toBe('completed');
    });

    it('stops the loop when the deployment row disappears mid-run', async () => {
        executeAgent.mockImplementation(async (_u: string, agentId: string) => {
            if (agentId === 'bootstrap-agent') await prisma.deployment.deleteMany({ where: { userId } });
            return okResult(agentId);
        });
        await expect(startDeployment()).rejects.toThrow(); // thrown by the helper's final lookup; the orchestrator itself resolved
        expect(executeAgent).toHaveBeenCalledTimes(1); // loop stopped at the missing row
    });
});
