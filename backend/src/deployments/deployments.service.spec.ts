import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DeploymentsService } from './deployments.service';

function setup({ row = null as any, user = { id: 'u1', email: 'a@b.co', plan: 'free' } as any, used = 0, active = false } = {}) {
    const prisma = {
        user: { findUnique: jest.fn(() => Promise.resolve(user)), update: jest.fn(() => Promise.resolve(user)) },
        deployment: {
            count: jest.fn(() => Promise.resolve(used)),
            create: jest.fn(({ data }) => Promise.resolve({ id: 'x', ...data })),
            findFirst: jest.fn(({ where }) => Promise.resolve(row && where.userId === row.userId && where.deployId === row.deployId ? row : null)),
            findMany: jest.fn((_args: any): Promise<any[]> => Promise.resolve([])),
            update: jest.fn(({ data }) => Promise.resolve({ ...row, ...data })),
            delete: jest.fn(() => Promise.resolve(row)),
        },
    };
    const pipeline = { start: jest.fn(), notify: jest.fn(), discardPlan: jest.fn(), isActive: jest.fn(() => active) };
    const releases = {
        rollback: jest.fn(() => Promise.reject(new Error('no earlier image'))),
        restart: jest.fn(() => Promise.resolve({ ok: true })),
        logs: jest.fn((_d: any, _n: number) => Promise.resolve([])),
        removeAll: jest.fn((_d: any) => Promise.resolve()),
    };
    const github = { getRepoToken: jest.fn(() => Promise.resolve(null)) };
    const updatedAt = new Date('2026-12-26T10:00:00Z');
    const variables = {
        list: jest.fn(() => Promise.resolve([{ name: 'DATABASE_URL', updatedAt }])),
        save: jest.fn(() => Promise.resolve()),
        remove: jest.fn((_id: string, name: string) => Promise.resolve(name === 'DATABASE_URL')),
    };
    return {
        svc: new DeploymentsService(prisma as any, pipeline as any, releases as any, github as any, variables as any),
        prisma,
        pipeline,
        releases,
        variables,
    };
}

const row = (over: Record<string, unknown> = {}) => ({
    id: 'x',
    deployId: 'dep-1',
    userId: 'u1',
    status: 'success',
    provider: 'gcp',
    environment: 'production',
    ...over,
});

describe('DeploymentsService', () => {
    describe('create', () => {
        it('stores a normalized request and starts the pipeline', async () => {
            const { svc, pipeline } = setup();
            const d = await svc.create('u1', { repo: 'https://gitlab.com/acme/shop', provider: 'AWS', directory: 'apps/api' });
            expect(d).toMatchObject({
                projectName: 'api',
                githubRepo: 'https://gitlab.com/acme/shop',
                repoDirectory: 'apps/api',
                provider: 'aws',
                environment: 'production',
                status: 'pending',
            });
            expect(pipeline.start).toHaveBeenCalledWith(d);
        });

        it.each([
            [{ repo: 'not a repo' }, /Give a repository/],
            [{ provider: 'heroku' }, /Provider must be/],
            [{ environment: 'moon' }, /Environment must be/],
            [{ budget: -1 }, /Budget must be/],
            [{ budget: 'x' as any }, /Budget must be/],
            [{ branch: 'a;rm -rf' }, /Invalid branch/],
            [{ directory: '../../etc' }, /must be a folder/],
        ])('refuses %j', async (over, message) => {
            const { svc, prisma } = setup();
            await expect(svc.create('u1', { repo: 'acme/shop', provider: 'aws', ...over })).rejects.toThrow(message);
            expect(prisma.deployment.create).not.toHaveBeenCalled();
        });

        it("stops at the plan's monthly limit", async () => {
            const input = { repo: 'acme/shop', provider: 'aws' };
            await expect(setup({ used: 9 }).svc.create('u1', input)).resolves.toBeDefined();
            await expect(setup({ used: 10 }).svc.create('u1', input)).rejects.toThrow(ForbiddenException);
            await expect(setup({ used: 5000, user: { email: 'a@b.co', plan: 'pro' } }).svc.create('u1', input)).resolves.toBeDefined();
        });
    });

    it("answers for another user's deployment as if there were none", async () => {
        const { svc, prisma, variables } = setup({ row: row({ userId: 'u2' }) });
        for (const call of ['get', 'approve', 'rerun', 'restart', 'stop', 'logs', 'remove', 'pullRequest', 'variables'] as const) {
            await expect(svc[call]('u1', 'dep-1')).rejects.toThrow(NotFoundException);
        }
        await expect(svc.saveVariables('u1', 'dep-1', [{ name: 'A', value: 'x' }])).rejects.toThrow(NotFoundException);
        await expect(svc.removeVariable('u1', 'dep-1', 'A')).rejects.toThrow(NotFoundException);
        expect(variables.save).not.toHaveBeenCalled();
        expect(variables.remove).not.toHaveBeenCalled();
        expect(prisma.deployment.delete).not.toHaveBeenCalled();
    });

    describe('variables', () => {
        const analysis = { envKeys: ['DATABASE_URL', 'API_KEY', 'PORT'] };

        it('suggests the names of .env.example that have no value yet, without the ones the platform sets', async () => {
            const { svc } = setup({ row: row({ analysis }) });
            await expect(svc.variables('u1', 'dep-1')).resolves.toEqual({
                variables: [{ name: 'DATABASE_URL', updatedAt: expect.any(Date) }],
                suggested: ['API_KEY'],
                pending: false,
            });
        });

        it('says when what runs was started with other values', async () => {
            const at = new Date('2026-12-26T10:00:00Z');
            const pending = async (status: string, variablesAt?: string) =>
                (await setup({ row: row({ variablesChangedAt: at, release: { status, image: 'i', variablesAt } }) }).svc.variables('u1', 'dep-1')).pending;
            expect(await pending('healthy')).toBe(true);
            expect(await pending('unhealthy', '2026-12-25T00:00:00.000Z')).toBe(true);
            expect(await pending('healthy', at.toISOString())).toBe(false);
            expect(await pending('stopped')).toBe(false);
        });

        it('saves and removes, also while the pipeline runs, and answers a name that is not there', async () => {
            const { svc, variables } = setup({ row: row(), active: true });
            await svc.saveVariables('u1', 'dep-1', [{ name: 'A', value: 'x' }]);
            expect(variables.save).toHaveBeenCalledWith('x', [{ name: 'A', value: 'x' }]);
            await svc.removeVariable('u1', 'dep-1', 'DATABASE_URL');
            await expect(svc.removeVariable('u1', 'dep-1', 'NOPE')).rejects.toThrow(NotFoundException);
        });
    });

    it('records who approved, then continues from the approval', async () => {
        const { svc, prisma, pipeline } = setup({ row: row({ status: 'awaiting_approval' }) });
        await svc.approve('u1', 'dep-1');
        expect(prisma.deployment.update.mock.calls[0][0].data).toMatchObject({ approvedBy: 'a@b.co', approvedAt: expect.any(Date) });
        expect(pipeline.start).toHaveBeenCalledWith(expect.anything(), 'approval');
    });

    it('approves and rejects only what is waiting', async () => {
        const { svc, pipeline } = setup({ row: row() });
        await expect(svc.approve('u1', 'dep-1')).rejects.toThrow(BadRequestException);
        await expect(svc.reject('u1', 'dep-1')).rejects.toThrow(BadRequestException);
        expect(pipeline.start).not.toHaveBeenCalled();
    });

    it('a rejection cancels with its reason and starts nothing', async () => {
        const { svc, prisma, pipeline } = setup({ row: row({ status: 'awaiting_approval', pipeline: [{ id: 'cost' }, { id: 'approval' }] }) });
        await svc.reject('u1', 'dep-1', 'too expensive');
        const { data } = prisma.deployment.update.mock.calls[0][0];
        expect(data.status).toBe('cancelled');
        expect(data.pipeline).toEqual([{ id: 'cost' }, expect.objectContaining({ status: 'failed', summary: 'rejected: too expensive' })]);
        expect(pipeline.start).not.toHaveBeenCalled();
    });

    it('a rerun needs a fresh approval', async () => {
        const { svc, prisma, pipeline } = setup({ row: row({ approvedAt: new Date() }) });
        await svc.rerun('u1', 'dep-1');
        expect(prisma.deployment.update.mock.calls[0][0].data).toEqual({ approvedAt: null, approvedBy: null, commit: null });
        expect(pipeline.start).toHaveBeenCalledWith(expect.anything(), 'analyze');
    });

    it('changes nothing while the pipeline runs', async () => {
        const { svc, prisma } = setup({ row: row({ release: {} }), active: true });
        for (const call of ['rerun', 'rollback', 'restart', 'stop', 'destroy', 'remove'] as const) {
            await expect(svc[call]('u1', 'dep-1')).rejects.toThrow(ConflictException);
        }
        expect(prisma.deployment.delete).not.toHaveBeenCalled();
    });

    it('turns a failed rollback into a readable answer', async () => {
        await expect(setup({ row: row() }).svc.rollback('u1', 'dep-1')).rejects.toThrow(new BadRequestException('no earlier image'));
    });

    it('removes the release before the record', async () => {
        const { svc, prisma, releases } = setup({ row: row({ release: { container: 'c1' } }) });
        await expect(svc.remove('u1', 'dep-1')).resolves.toMatchObject({ deleted: true, results: [{ step: 'release' }] });
        expect(releases.removeAll.mock.invocationCallOrder[0]).toBeLessThan(prisma.deployment.delete.mock.invocationCallOrder[0]);
    });

    it('an account deletion goes on when one release cannot be removed', async () => {
        const { svc, prisma, releases } = setup();
        prisma.deployment.findMany.mockResolvedValue([row(), row({ deployId: 'dep-2' })]);
        releases.removeAll.mockRejectedValueOnce(new Error('runner is down'));
        await expect(svc.removeAllFor({ userId: 'u1' })).resolves.toBeUndefined();
        expect(releases.removeAll).toHaveBeenCalledTimes(2);
    });
});
