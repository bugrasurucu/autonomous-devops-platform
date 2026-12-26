import { PipelineService } from '../../src/pipeline/pipeline.service';
import type { StageRecord } from '../../src/pipeline/types';
import { PrismaService } from '../../src/prisma/prisma.service';
import { VariablesService } from '../../src/variables/variables.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

// Reading the repository and running the scanners are the only replaced parts: they reach GitHub and the runner.
jest.mock('../../src/pipeline/repo-analyzer', () => {
    const real = jest.requireActual('../../src/pipeline/repo-analyzer');
    return {
        ...real,
        analyzeRepository: jest.fn(async () => ({
            host: 'github',
            repo: 'acme/api',
            ref: 'main',
            commit: 'abcdef1234567890',
            description: '',
            rootFiles: ['package.json', 'package-lock.json'],
            runtime: 'node',
            framework: 'Express',
            runtimeVersion: null,
            packageManager: 'npm',
            port: 3000,
            portSource: 'framework-default',
            hasDockerfile: false,
            dockerfile: null,
            hasDockerignore: false,
            hasBuildScript: true,
            startCommand: 'npm start',
            entrypoint: null,
            databases: ['postgresql'],
            dependencies: ['express', 'pg'],
            envKeys: [],
            monorepo: false,
        })),
    };
});
const mockVerify = jest.fn();
jest.mock('../../src/pipeline/checks', () => {
    const real = jest.requireActual('../../src/pipeline/checks');
    return { ...real, verifyBundle: (...a: unknown[]) => mockVerify(...a) };
});

const passing = [
    { id: 'validate', tool: 'tofu validate', executed: true, ok: true, blocking: true, summary: 'valid (0 warnings)' },
    { id: 'checkov', tool: 'checkov', executed: true, ok: true, blocking: false, summary: '120 passed, 0 failed' },
    { id: 'hadolint', tool: 'hadolint', executed: true, ok: true, blocking: true, summary: '0 finding(s)' },
];

describe('pipeline (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let svc: PipelineService;
    let userId: string;
    let events: Array<{ name: string; payload: any }>;
    let release: jest.Mock;
    let review: jest.Mock;

    const create = (data: Record<string, unknown> = {}) =>
        prisma.deployment.create({
            data: {
                userId,
                deployId: uniq('dep'),
                projectName: 'api',
                githubRepo: 'acme/api',
                provider: 'aws',
                region: 'us-east-1',
                environment: 'staging',
                budget: 500,
                ...data,
            },
        });
    const load = async (id: string) => {
        const row = await prisma.deployment.findUniqueOrThrow({ where: { id } });
        return { row, stages: Object.fromEntries((row.pipeline as unknown as StageRecord[]).map((s) => [s.id, s.status])) };
    };

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        userId = (await prisma.user.create({ data: { email: `${uniq('p')}@t.test`, passwordHash: 'x' } })).id;
        delete process.env.PROVISION_MODE;
    });

    beforeEach(() => {
        events = [];
        mockVerify.mockResolvedValue(passing);
        release = jest.fn(async () => ({
            status: 'passed',
            summary: 'running at http://localhost:4510',
            checks: [],
            release: { url: 'http://localhost:4510' },
        }));
        review = jest.fn(async (_u: string, agentId: string) => ({ agentId, model: null, text: null, skipped: 'no model' }));
        svc = new PipelineService(
            prisma,
            { emit: (name: string, payload: any) => events.push({ name, payload }) } as any,
            { review } as any,
            { getRepoToken: async () => null } as any,
            { release } as any,
            { plan: async () => null, connectionFor: async () => null, discard: async () => undefined } as any,
            new VariablesService(prisma, { get: (_k: string, d?: any) => d } as any),
        );
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('runs every stage for staging and stores analysis, bundle and cost', async () => {
        const d = await create();
        await svc.execute(d.id, 'analyze');
        const { row, stages } = await load(d.id);
        expect(row.status).toBe('success');
        expect(stages).toEqual({
            analyze: 'passed',
            generate: 'passed',
            verify: 'passed',
            cost: 'passed',
            approval: 'passed',
            provision: 'skipped',
            release: 'passed',
        });
        expect(row.commit).toBe('abcdef1234567890');
        expect((row.bundle as any).files.map((f: any) => f.path)).toEqual(
            expect.arrayContaining(['Dockerfile', 'infra/main.tf', 'infra/database.tf', '.github/workflows/deploy.yml']),
        );
        expect((row.costReport as any).monthlyUsd).toBeGreaterThan(0);
        expect(row.cost).toBe((row.costReport as any).monthlyUsd);
        expect(release).toHaveBeenCalledTimes(1);
        expect(events.some((e) => e.name === 'deploy.success')).toBe(true);
        expect(events.filter((e) => e.name === 'deployment.updated').length).toBeGreaterThan(7);
    });

    it('waits for approval in production and continues after it', async () => {
        const d = await create({ environment: 'production' });
        await svc.execute(d.id, 'analyze');
        let s = await load(d.id);
        expect(s.row.status).toBe('awaiting_approval');
        expect(s.stages.approval).toBe('waiting');
        expect(s.stages.release).toBe('pending');
        expect(release).not.toHaveBeenCalled();

        await prisma.deployment.update({ where: { id: d.id }, data: { approvedAt: new Date(), approvedBy: 'lead@t.test' } });
        await svc.execute(d.id, 'approval');
        s = await load(d.id);
        expect(s.row.status).toBe('success');
        expect((s.row.pipeline as any[]).find((x) => x.id === 'approval').summary).toContain('lead@t.test');
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("names the app's variables in the generated Dockerfile, for the build to read, without their values", async () => {
        const d = await create();
        await new VariablesService(prisma, { get: (_k: string, x?: any) => x } as any).save(d.id, [
            { name: 'POSTGRES_URL', value: 'postgres://app:hunter2@db/app' },
        ]);
        await svc.execute(d.id, 'analyze');
        const { row } = await load(d.id);
        expect(row.status).toBe('success');
        expect((row.bundle as any).files.find((f: any) => f.path === 'Dockerfile').content).toContain('--mount=type=secret,id=POSTGRES_URL,env=POSTGRES_URL');
        expect(JSON.stringify(row)).not.toContain('hunter2');
    });

    it('stops at verify when tofu validate fails, and never releases', async () => {
        mockVerify.mockResolvedValue([{ ...passing[0], ok: false, summary: '2 error(s), 0 warning(s)' }, passing[1], passing[2]]);
        const d = await create();
        await svc.execute(d.id, 'analyze');
        const { row, stages } = await load(d.id);
        expect(row.status).toBe('failed');
        expect(row.error).toContain('Validate and scan');
        expect(stages.verify).toBe('failed');
        expect(stages.cost).toBe('pending');
        expect(release).not.toHaveBeenCalled();
        expect(review).toHaveBeenCalledWith(userId, 'pipeline-agent', expect.any(String), expect.any(String), d.deployId);
    });

    it('lets Checkov findings through as a warning for the approver', async () => {
        mockVerify.mockResolvedValue([passing[0], { ...passing[1], ok: false, summary: '118 passed, 2 failed' }, passing[2]]);
        const d = await create();
        await svc.execute(d.id, 'analyze');
        const { row, stages } = await load(d.id);
        expect(stages.verify).toBe('warning');
        expect(row.status).toBe('success');
    });

    it('blocks a deployment whose cost is over its budget', async () => {
        const d = await create({ budget: 5 });
        await svc.execute(d.id, 'analyze');
        const { row, stages } = await load(d.id);
        expect(stages.cost).toBe('failed');
        expect(row.status).toBe('failed');
        expect(row.error).toMatch(/over the \$5\.00 budget/);
        expect(release).not.toHaveBeenCalled();
    });

    it('records a failed release and asks the reliability agent to diagnose it', async () => {
        release.mockResolvedValue({
            status: 'failed',
            summary: 'build failed after 12s',
            checks: [],
            release: null,
            evidence: 'npm ERR! missing script: start',
        });
        const d = await create();
        await svc.execute(d.id, 'analyze');
        const { row, stages } = await load(d.id);
        expect(stages.release).toBe('failed');
        expect(row.status).toBe('failed');
        expect(review).toHaveBeenCalledWith(userId, 'sre-agent', expect.any(String), expect.stringContaining('missing script'), d.deployId);
    });

    it('marks runs interrupted by a restart as failed', async () => {
        const d = await create({
            status: 'running',
            pipeline: [{ id: 'analyze', title: 'Analyze repository', agentId: 'bootstrap-agent', status: 'running', summary: '', checks: [] }],
        });
        await svc.onModuleInit();
        const row = await prisma.deployment.findUniqueOrThrow({ where: { id: d.id } });
        expect(row.status).toBe('failed');
        expect((row.pipeline as any[])[0].status).toBe('failed');
    });
});
