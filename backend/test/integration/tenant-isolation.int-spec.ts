import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentsService } from '../../src/deployments/deployments.service';
import { IncidentsService } from '../../src/incidents/incidents.service';
import { SettingsService } from '../../src/settings/settings.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

describe('tenant isolation (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let deployments: DeploymentsService;
    let incidents: IncidentsService;
    let settings: SettingsService;
    let alice: { id: string };
    let bob: { id: string };
    let aliceDeploy: { id: string; deployId: string };
    let aliceIncident: { id: string };

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        const emit = { emit: jest.fn() } as any;
        deployments = new DeploymentsService(prisma, {} as any, {} as any, {} as any, {} as any, emit);
        incidents = new IncidentsService(prisma, emit, {} as any);
        settings = new SettingsService(prisma, { get: (_k: string, d?: any) => d } as unknown as ConfigService);

        alice = await prisma.user.create({ data: { email: `${uniq('alice')}@t.test`, passwordHash: 'x', name: 'Alice' } });
        bob = await prisma.user.create({ data: { email: `${uniq('bob')}@t.test`, passwordHash: 'x', name: 'Bob' } });
        aliceDeploy = await prisma.deployment.create({
            data: { userId: alice.id, deployId: uniq('DEP'), projectName: 'alice-app' },
        });
        aliceIncident = await prisma.incident.create({ data: { userId: alice.id, title: 'alice incident' } });
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    describe('deployments', () => {
        it("lists only the caller's deployments", async () => {
            expect(await deployments.findAll(alice.id)).toHaveLength(1);
            expect(await deployments.findAll(bob.id)).toHaveLength(0);
        });

        it("cannot read another user's deployment by id or deployId", async () => {
            expect(await deployments.findOne(bob.id, aliceDeploy.id)).toBeNull();
            expect(await deployments.findOne(bob.id, aliceDeploy.deployId)).toBeNull();
            expect(await deployments.findOne(alice.id, aliceDeploy.deployId)).not.toBeNull();
        });

        it("cannot stop or delete another user's deployment, and the row survives", async () => {
            await expect(deployments.stop(bob.id, aliceDeploy.id)).rejects.toThrow('Deployment not found');
            await expect(deployments.delete(bob.id, aliceDeploy.deployId)).rejects.toThrow('Deployment not found');
            const still = await prisma.deployment.findUnique({ where: { id: aliceDeploy.id } });
            expect(still).not.toBeNull();
            expect(still!.status).not.toBe('cancelled');
        });
    });

    describe('incidents', () => {
        it("cannot see or resolve another user's incident", async () => {
            expect(await incidents.findAll(bob.id)).toHaveLength(0);
            await expect(incidents.resolve(bob.id, aliceIncident.id)).rejects.toThrow(NotFoundException);
            const row = await prisma.incident.findUnique({ where: { id: aliceIncident.id } });
            expect(row!.status).toBe('active');
        });

        it('the owner can resolve their own incident', async () => {
            await incidents.resolve(alice.id, aliceIncident.id, 'fixed');
            const row = await prisma.incident.findUnique({ where: { id: aliceIncident.id } });
            expect(row!.status).toBe('resolved');
        });
    });

    describe('API keys', () => {
        it('stores keys encrypted, never returns the plaintext, and scopes deletion by owner', async () => {
            const secret = 'sk-live-super-secret-123456789';
            const created = await settings.createApiKey(alice.id, 'openai', secret, 'main');

            const raw = await prisma.apiKey.findUnique({ where: { id: created.id } });
            expect(raw!.encryptedKey).not.toContain(secret);

            const listed = await settings.getApiKeys(alice.id);
            expect(JSON.stringify(listed)).not.toContain(secret);
            expect(listed[0].maskedKey).toMatch(/\*\*\*\*/);
            expect(await settings.getApiKeys(bob.id)).toHaveLength(0);

            await expect(settings.deleteApiKey(bob.id, created.id)).rejects.toThrow(NotFoundException);
            expect(await prisma.apiKey.count({ where: { id: created.id } })).toBe(1);
            await expect(settings.deleteApiKey(alice.id, created.id)).resolves.toEqual({ deleted: true });
        });
    });
});
