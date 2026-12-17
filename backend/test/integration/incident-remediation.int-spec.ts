import { PrismaService } from '../../src/prisma/prisma.service';
import { IncidentsService } from '../../src/incidents/incidents.service';
import * as remediation from '../../src/incidents/remediation';
import { createPrisma, resetDatabase, uniq } from './helpers';

describe('incident auto-heal is honest (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let svc: IncidentsService;
    let userId: string;
    const events: any[] = [];

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        const emit = { emit: (n: string, p: any) => events.push([n, p]) } as any;
        const agents = { executeAgent: async () => ({ toolCalls: [], model: 'm', durationMs: 1200, executionId: 'abcdef123456' }) } as any;
        svc = new IncidentsService(prisma, emit, agents);
        // the autonomous 5s timer is irrelevant here; drive auto-heal explicitly
        jest.spyOn(global, 'setTimeout').mockImplementation(((fn: any, ms?: number) => (ms === 5000 ? 0 : setImmediate(fn))) as any);
        userId = (await prisma.user.create({ data: { email: `${uniq('sre')}@t.test`, passwordHash: 'x' } })).id;
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    const status = async (id: string) => prisma.incident.findUnique({ where: { id } });

    it('a real incident with NO executable target stays open with a manual-action note (never "auto-healed")', async () => {
        const inc = await svc.create(userId, 'High CPU utilization on backend', '[Prometheus] CPU 91%', 'high');
        await svc.autoHealNow(userId, inc.id);
        const row = await status(inc.id);
        expect(row!.status).toBe('active');
        expect(row!.resolution).toContain('manual action required');
        expect(row!.resolution).not.toMatch(/Auto-Healed|Scaled ECS/i);
    });

    it('an incident targeting a deployment resolves only after a VERIFIED real remediation', async () => {
        const spy = jest.spyOn(remediation, 'remediateContainer').mockResolvedValue({
            executed: true, ok: true, action: 'raise_cpu', container: 'orbitron-live-dep77', summary: 'raise_cpu applied (cpus 1 → 2); container verified running',
        });
        const inc = await svc.create(userId, 'High CPU utilization', 'saturated [deploy:DEP-77]', 'high');
        await svc.autoHealNow(userId, inc.id);
        expect(spy).toHaveBeenCalledWith('DEP-77', 'raise_cpu');
        const row = await status(inc.id);
        expect(row!.status).toBe('resolved');
        expect(row!.resolution).toContain('REAL remediation');
    });

    it('a failed real remediation leaves the incident active', async () => {
        jest.spyOn(remediation, 'remediateContainer').mockResolvedValue({
            executed: true, ok: false, action: 'restart', container: 'orbitron-live-dep78', summary: 'restart ran but orbitron-live-dep78 is not running afterwards',
        });
        const inc = await svc.create(userId, '502 error rate spike', 'down [deploy:DEP-78]', 'critical');
        await svc.autoHealNow(userId, inc.id);
        const row = await status(inc.id);
        expect(row!.status).toBe('active');
        expect(row!.resolution).toContain('NOT resolved');
    });

    it('simulated demo incidents still resolve, clearly labelled [SIMULATED]', async () => {
        const inc = await svc.simulate(userId);
        expect(inc.description).toMatch(/^\[Simulated\]/);
        await svc.autoHealNow(userId, inc.id);
        const row = await status(inc.id);
        expect(row!.status).toBe('resolved');
        expect(row!.resolution).toMatch(/^\[SIMULATED\]/);
    });

    it('webhooks carry a validated deploy tag, and reject injected ones', async () => {
        const ok = await svc.ingestCloudWebhook(userId, 'aws', { alarmName: 'cpu high', deployId: 'DEP-55' });
        expect(ok.description).toContain('[deploy:DEP-55]');
        const bad = await svc.ingestCloudWebhook(userId, 'aws', { alarmName: 'cpu high', deployId: 'x]; rm -rf [deploy:../..' });
        expect(bad.description).not.toContain('[deploy:');
    });
});
