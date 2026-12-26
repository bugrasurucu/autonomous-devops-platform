import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentsService } from '../../src/deployments/deployments.service';
import { IncidentsService } from '../../src/incidents/incidents.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { SettingsService } from '../../src/settings/settings.service';
import { VariablesService } from '../../src/variables/variables.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

describe('tenant isolation (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let deployments: DeploymentsService;
    let incidents: IncidentsService;
    let settings: SettingsService;
    let variables: VariablesService;
    let alice: { id: string };
    let bob: { id: string };
    let aliceDeploy: { id: string; deployId: string };
    let aliceIncident: { id: string };
    const pipeline = { start: jest.fn(), notify: jest.fn(), isActive: () => false } as any;
    const releases = { runtime: () => ({ kind: 'none' }), removeAll: jest.fn(), stop: jest.fn() } as any;

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        const emit = { emit: jest.fn() } as any;
        variables = new VariablesService(prisma, { get: (_k: string, d?: any) => d } as unknown as ConfigService);
        deployments = new DeploymentsService(prisma, pipeline, releases, { getRepoToken: async () => null } as any, variables);
        incidents = new IncidentsService(prisma, emit, { remediate: jest.fn(), tick: jest.fn() } as any);
        settings = new SettingsService(prisma, { get: (_k: string, d?: any) => d } as unknown as ConfigService);
        alice = await prisma.user.create({ data: { email: `${uniq('alice')}@t.test`, passwordHash: 'x', name: 'Alice' } });
        bob = await prisma.user.create({ data: { email: `${uniq('bob')}@t.test`, passwordHash: 'x', name: 'Bob' } });
        aliceDeploy = await prisma.deployment.create({ data: { userId: alice.id, deployId: uniq('dep'), projectName: 'alice-app', status: 'success' } });
        aliceIncident = await prisma.incident.create({ data: { userId: alice.id, title: 'alice incident' } });
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    describe('deployments', () => {
        it("lists only the caller's deployments", async () => {
            expect(await deployments.list(alice.id)).toHaveLength(1);
            expect(await deployments.list(bob.id)).toHaveLength(0);
        });

        it("cannot read, approve, stop or delete another user's deployment", async () => {
            await expect(deployments.get(bob.id, aliceDeploy.deployId)).rejects.toThrow(NotFoundException);
            await expect(deployments.approve(bob.id, aliceDeploy.deployId)).rejects.toThrow(NotFoundException);
            await expect(deployments.stop(bob.id, aliceDeploy.deployId)).rejects.toThrow(NotFoundException);
            await expect(deployments.remove(bob.id, aliceDeploy.deployId)).rejects.toThrow(NotFoundException);
            expect(await prisma.deployment.findUnique({ where: { id: aliceDeploy.id } })).not.toBeNull();
            expect((await deployments.get(alice.id, aliceDeploy.deployId)).deployId).toBe(aliceDeploy.deployId);
        });

        it("keeps an app's variables encrypted, to their owner, and with the deployment they belong to", async () => {
            const input = [
                { name: 'DATABASE_URL', value: 'postgres://app:hunter2@db/app' },
                { name: 'MODE', value: 'one' },
            ];
            await expect(deployments.saveVariables(bob.id, aliceDeploy.deployId, input)).rejects.toThrow(NotFoundException);
            await deployments.saveVariables(alice.id, aliceDeploy.deployId, input);
            await deployments.saveVariables(alice.id, aliceDeploy.deployId, [{ name: 'MODE', value: 'two' }]);
            await expect(deployments.variables(bob.id, aliceDeploy.deployId)).rejects.toThrow(NotFoundException);
            await expect(deployments.removeVariable(bob.id, aliceDeploy.deployId, 'MODE')).rejects.toThrow(NotFoundException);

            const { values, changedAt } = await variables.of(aliceDeploy.id);
            expect(values).toEqual({ DATABASE_URL: 'postgres://app:hunter2@db/app', MODE: 'two' });
            expect(changedAt).toBe((await prisma.deployment.findUniqueOrThrow({ where: { id: aliceDeploy.id } })).variablesChangedAt?.toISOString());
            // neither the page's data, the list nor the table itself shows a value
            const seen = [
                await deployments.variables(alice.id, aliceDeploy.deployId),
                await deployments.get(alice.id, aliceDeploy.deployId),
                await deployments.list(alice.id),
                await prisma.deploymentVariable.findMany(),
            ];
            expect(JSON.stringify(seen)).not.toMatch(/hunter2|two/);

            const gone = await prisma.deployment.create({ data: { userId: alice.id, deployId: uniq('dep'), projectName: 'gone' } });
            await deployments.saveVariables(alice.id, gone.deployId, [{ name: 'A', value: 'x' }]);
            await prisma.deployment.delete({ where: { id: gone.id } });
            expect(await prisma.deploymentVariable.count({ where: { deploymentId: gone.id } })).toBe(0);
            expect(await prisma.deploymentVariable.count({ where: { deploymentId: aliceDeploy.id } })).toBe(2);
        });

        it('validates input and starts the pipeline for a new deployment', async () => {
            await expect(deployments.create(alice.id, { repo: 'not a repo', provider: 'aws' })).rejects.toThrow(/repository/);
            await expect(deployments.create(alice.id, { repo: 'acme/api', provider: 'heroku' })).rejects.toThrow(/Provider/);
            await expect(deployments.create(alice.id, { repo: 'acme/api', provider: 'aws', budget: -1 })).rejects.toThrow(/Budget/);
            await expect(deployments.create(alice.id, { repo: 'acme/api', provider: 'aws', directory: '../outside' })).rejects.toThrow(/directory/);
            const service = await deployments.create(alice.id, { repo: 'acme/mono', provider: 'kubernetes', directory: './apps/billing/' });
            expect(service).toMatchObject({ repoDirectory: 'apps/billing', projectName: 'billing' });
            const d = await deployments.create(alice.id, {
                repo: 'https://github.com/acme/api',
                provider: 'gcp',
                region: 'gcp:europe-west3',
                environment: 'staging',
                budget: 50,
            });
            expect(d).toMatchObject({ githubRepo: 'acme/api', provider: 'gcp', region: 'europe-west3', environment: 'staging', status: 'pending' });
            expect(d.deployId).toMatch(/^dep-[0-9a-f]{10}$/);
            expect(pipeline.start).toHaveBeenCalledWith(expect.objectContaining({ id: d.id }));
        });

        it('enforces the monthly plan limit', async () => {
            const carol = await prisma.user.create({ data: { email: `${uniq('carol')}@t.test`, passwordHash: 'x' } });
            await prisma.deployment.createMany({ data: Array.from({ length: 10 }, () => ({ userId: carol.id, deployId: uniq('dep'), projectName: 'x' })) });
            await expect(deployments.create(carol.id, { repo: 'acme/api', provider: 'aws' })).rejects.toThrow(/10 deployments a month/);
        });
    });

    describe('incidents', () => {
        it("cannot see or resolve another user's incident", async () => {
            expect(await incidents.findAll(bob.id)).toHaveLength(0);
            await expect(incidents.resolve(bob.id, aliceIncident.id)).rejects.toThrow(NotFoundException);
            const row = await prisma.incident.findUnique({ where: { id: aliceIncident.id } });
            expect(row.status).toBe('active');
        });

        it("cannot link an incident to another user's deployment", async () => {
            await expect(incidents.create(bob.id, { title: 'x', deployId: aliceDeploy.deployId })).rejects.toThrow(/No such deployment/);
        });

        it('the owner can resolve their own incident', async () => {
            await incidents.resolve(alice.id, aliceIncident.id, 'fixed');
            const row = await prisma.incident.findUnique({ where: { id: aliceIncident.id } });
            expect(row.status).toBe('resolved');
        });
    });

    describe('API keys', () => {
        it('stores keys encrypted, never returns the plaintext, and scopes deletion by owner', async () => {
            const secret = 'sk-live-super-secret-123456789';
            const created = await settings.createApiKey(alice.id, 'openai', secret, 'main');
            const raw = await prisma.apiKey.findUnique({ where: { id: created.id } });
            expect(raw.encryptedKey).not.toContain(secret);
            const listed = await settings.getApiKeys(alice.id);
            expect(JSON.stringify(listed)).not.toContain(secret);
            expect(listed[0].maskedKey).toMatch(/\*\*\*\*/);
            expect(await settings.getApiKeys(bob.id)).toHaveLength(0);
            await expect(settings.deleteApiKey(bob.id, created.id)).rejects.toThrow(NotFoundException);
            expect(await prisma.apiKey.count({ where: { id: created.id } })).toBe(1);
            await expect(settings.deleteApiKey(alice.id, created.id)).resolves.toEqual({ deleted: true });
        });

        it('refuses unknown providers', async () => {
            await expect(settings.createApiKey(alice.id, 'mystery', 'key-1234567890')).rejects.toThrow(/Provider/);
        });
    });
});
