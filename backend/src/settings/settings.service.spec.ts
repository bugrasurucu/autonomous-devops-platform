import { NotFoundException } from '@nestjs/common';
import { AGENTS } from '../agents/definitions';
import { SettingsService } from './settings.service';

const SECRET = 'sk-test-1234567890abcd';

function setup(user: Record<string, unknown> = { plan: 'starter', email: 'a@b.co' }) {
    const keys: any[] = [];
    const prisma = {
        agentConfig: { upsert: jest.fn(({ create }) => Promise.resolve(create)) },
        apiKey: {
            create: jest.fn(({ data }) => {
                const row = { id: `k${keys.length}`, createdAt: new Date(0), ...data };
                keys.push(row);
                return Promise.resolve(row);
            }),
            findMany: jest.fn(() => Promise.resolve(keys)),
            findFirst: jest.fn(({ where }) => Promise.resolve(keys.find((k) => k.id === where.id && k.userId === where.userId) ?? null)),
            delete: jest.fn(() => Promise.resolve({})),
        },
        user: { findUnique: jest.fn(() => Promise.resolve(user)) },
        deployment: { count: jest.fn(() => Promise.resolve(3)) },
    };
    return { svc: new SettingsService(prisma as any, { get: () => 'unit-test-encryption-key' } as any), prisma, keys };
}

describe('SettingsService', () => {
    it('stores model keys encrypted and only ever shows a mask', async () => {
        const { svc, keys } = setup();
        const created = await svc.createApiKey('u1', 'OpenAI', SECRET);
        const listed = await svc.getApiKeys('u1');
        expect(keys[0].encryptedKey).not.toContain(SECRET);
        expect(created.maskedKey).toBe('sk-t****abcd');
        expect(listed[0].maskedKey).toBe('sk-t****abcd');
        expect(JSON.stringify([created, listed])).not.toContain(SECRET);
        expect(JSON.stringify([created, listed])).not.toContain(keys[0].encryptedKey);
    });

    it('shows a key it can no longer decrypt as masked, not as an error', async () => {
        const { svc, keys } = setup();
        await svc.createApiKey('u1', 'openai', SECRET);
        keys[0].encryptedKey = 'garbage';
        await expect(svc.getApiKeys('u1')).resolves.toMatchObject([{ maskedKey: '****' }]);
    });

    it('refuses unknown providers, short keys and private Ollama addresses', async () => {
        const { svc } = setup();
        await expect(svc.createApiKey('u1', 'acme', SECRET)).rejects.toThrow(/Provider must be one of/);
        await expect(svc.createApiKey('u1', 'openai', 'short')).rejects.toThrow(/invalid/);
        const env = process.env.ALLOW_PRIVATE_URLS;
        delete process.env.ALLOW_PRIVATE_URLS;
        await expect(svc.createApiKey('u1', 'ollama', 'http://169.254.169.254/latest')).rejects.toThrow(/ALLOW_PRIVATE_URLS/);
        if (env !== undefined) process.env.ALLOW_PRIVATE_URLS = env;
    });

    it("does not delete another user's key", async () => {
        const { svc, prisma } = setup();
        await svc.createApiKey('u1', 'openai', SECRET);
        await expect(svc.deleteApiKey('u2', 'k0')).rejects.toThrow(NotFoundException);
        expect(prisma.apiKey.delete).not.toHaveBeenCalled();
        await expect(svc.deleteApiKey('u1', 'k0')).resolves.toEqual({ deleted: true });
    });

    it('checks the agent and the model, and trims the prompt', async () => {
        const { svc } = setup();
        const id = AGENTS[0].id;
        await expect(svc.updateAgentModel('u1', 'nobody', {})).rejects.toThrow(NotFoundException);
        await expect(svc.updateAgentModel('u1', id, { model: 'mystery-1' })).rejects.toThrow(/Unknown model/);
        await expect(svc.updateAgentModel('u1', id, { model: 5 })).rejects.toThrow(/must be a string/);
        const saved: any = await svc.updateAgentModel('u1', id, { customPrompt: `  ${'x'.repeat(3000)}`, enabled: 0 });
        expect(saved.customPrompt).toHaveLength(2000);
        expect(saved.enabled).toBe(false);
        await expect(svc.updateAgentModel('u1', id, { customPrompt: '   ' })).resolves.toMatchObject({ customPrompt: null });
    });

    it("reports the plan's limits", async () => {
        await expect(setup().svc.getUsage('u1')).resolves.toEqual({ plan: 'starter', deploysThisMonth: 3, deployLimit: 50, tokenBudget: 1_000_000 });
    });
});
