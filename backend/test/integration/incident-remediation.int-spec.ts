import { IncidentsService } from '../../src/incidents/incidents.service';
import { ReleaseWatcherService } from '../../src/pipeline/release-watcher.service';
import { ReleaseService } from '../../src/pipeline/release.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ContainerInfo, ContainerRuntime, ProbeResult, setContainerRuntime } from '../../src/runtime/container-runtime';
import { VariablesService } from '../../src/variables/variables.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

/** A runner stand-in: the app answers or not, a restart or a rollback can bring it back. */
function fakeRuntime(opts: { healsOnRestart: boolean; healsOnRollback: boolean }) {
    let answering = false;
    const calls: string[] = [];
    const info = (): ContainerInfo => ({
        id: 'c1',
        running: answering,
        startedAt: '',
        status: answering ? 'running' : 'exited',
        memBytes: 0,
        nanoCpus: 0,
        exitCode: answering ? 0 : 1,
        oomKilled: false,
    });
    const rt: ContainerRuntime = {
        kind: 'runner',
        capabilities: async () => ({ release: true, kubernetes: false, provision: false, images: null }),
        release: async () => {
            throw new Error('not used');
        },
        run: async (o) => {
            calls.push(`run ${o.image}`);
            if (opts.healsOnRollback) answering = true;
        },
        probe: async (): Promise<ProbeResult> =>
            answering ? { reachable: true, status: 200, ms: 3 } : { reachable: false, status: null, ms: 0, error: 'ECONNREFUSED' },
        remove: async () => undefined,
        inspect: async () => info(),
        logs: async () => ['boom'],
        restart: async () => {
            calls.push('restart');
            if (opts.healsOnRestart) answering = true;
        },
        update: async () => undefined,
    };
    return {
        rt,
        calls,
        setAnswering: (v: boolean) => {
            answering = v;
        },
    };
}

describe('release watcher and incident recovery (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let releases: ReleaseService;
    let watcher: ReleaseWatcherService;
    let incidents: IncidentsService;
    let userId: string;
    const events: Array<{ name: string; payload: any }> = [];
    const emitter = { emit: (name: string, payload: any) => events.push({ name, payload }) } as any;

    const released = (
        history = [
            { image: 'orbitron-app-x:old', commit: null, at: '', result: 'healthy' },
            { image: 'orbitron-app-x:new', commit: 'b', at: '', result: 'healthy' },
        ],
    ) =>
        prisma.deployment.create({
            data: {
                userId,
                deployId: uniq('dep'),
                projectName: 'web',
                status: 'success',
                environment: 'staging',
                release: {
                    container: 'orbitron-live-x',
                    port: 4510,
                    containerPort: 3000,
                    image: 'orbitron-app-x:new',
                    status: 'healthy',
                    url: 'http://localhost:4510',
                    history,
                } as any,
            },
        });

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        userId = (await prisma.user.create({ data: { email: `${uniq('sre')}@t.test`, passwordHash: 'x' } })).id;
        releases = new ReleaseService(prisma, new VariablesService(prisma, { get: (_k: string, d?: any) => d } as any));
        releases.startupMs = 50;
        releases.probeEveryMs = 10;
        watcher = new ReleaseWatcherService(prisma, releases, emitter);
        incidents = new IncidentsService(prisma, emitter, watcher);
    });

    // every test watches only its own release
    beforeEach(async () => {
        await prisma.incident.deleteMany();
        await prisma.deployment.deleteMany();
    });
    afterEach(() => setContainerRuntime(null));
    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('opens an incident after two failed checks, restarts, verifies and resolves it', async () => {
        const f = fakeRuntime({ healsOnRestart: true, healsOnRollback: false });
        setContainerRuntime(f.rt);
        const d = await released();
        expect((await watcher.tick()).find((r) => r.deployId === d.deployId)).toMatchObject({ ok: false, failures: 1 });
        expect(await prisma.incident.count({ where: { deployId: d.deployId } })).toBe(0);
        await watcher.tick();
        const incident = await prisma.incident.findFirstOrThrow({ where: { deployId: d.deployId } });
        expect(incident).toMatchObject({ source: 'watcher', status: 'resolved' });
        expect(incident.resolution).toMatch(/restart/);
        expect((incident.actions as any[])[0]).toMatchObject({ action: 'restart', executed: true, ok: true });
        expect(f.calls).toEqual(['restart']);
        expect(events.some((e) => e.name === 'incident.resolved' && e.payload.deployId === d.deployId)).toBe(true);
    });

    it('rolls back to the previous healthy image when a restart does not help', async () => {
        const f = fakeRuntime({ healsOnRestart: false, healsOnRollback: true });
        setContainerRuntime(f.rt);
        const d = await released();
        await watcher.tick();
        await watcher.tick();
        const incident = await prisma.incident.findFirstOrThrow({ where: { deployId: d.deployId } });
        expect(incident.status).toBe('resolved');
        expect((incident.actions as any[]).map((a) => a.action)).toEqual(['restart', 'rollback']);
        expect(f.calls).toEqual(['restart', 'run orbitron-app-x:old']);
        const row = await prisma.deployment.findUniqueOrThrow({ where: { id: d.id } });
        expect((row.release as any).image).toBe('orbitron-app-x:old');
    });

    it('leaves the incident open for a person when nothing works', async () => {
        const f = fakeRuntime({ healsOnRestart: false, healsOnRollback: false });
        setContainerRuntime(f.rt);
        const d = await released([{ image: 'orbitron-app-x:new', commit: null, at: '', result: 'healthy' }]);
        await watcher.tick();
        await watcher.tick();
        const incident = await prisma.incident.findFirstOrThrow({ where: { deployId: d.deployId } });
        expect(incident.status).toBe('active');
        expect(incident.resolution).toMatch(/needs a person/);
        expect((incident.actions as any[]).find((a) => a.action === 'rollback')).toMatchObject({ executed: false });
    });

    it('a healthy release opens nothing', async () => {
        const f = fakeRuntime({ healsOnRestart: true, healsOnRollback: true });
        f.setAnswering(true);
        setContainerRuntime(f.rt);
        const d = await released();
        await watcher.tick();
        await watcher.tick();
        expect(await prisma.incident.count({ where: { deployId: d.deployId } })).toBe(0);
    });

    it('turns Alertmanager webhooks into incidents and resolves them', async () => {
        const firing = await incidents.ingestWebhook(userId, 'alertmanager', {
            alerts: [{ status: 'firing', labels: { alertname: 'HighLatency', severity: 'high' }, annotations: { summary: 'p99 > 2s' } }],
        });
        expect(firing.received).toBe(1);
        const row = await prisma.incident.findFirstOrThrow({ where: { title: '[alertmanager] HighLatency' } });
        expect(row).toMatchObject({ source: 'webhook', severity: 'high', status: 'active' });
        await incidents.ingestWebhook(userId, 'alertmanager', { alerts: [{ status: 'resolved', labels: { alertname: 'HighLatency' } }] });
        expect((await prisma.incident.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('resolved');
        await expect(incidents.ingestWebhook(userId, 'x', { foo: 1 })).rejects.toThrow(/Alertmanager/);
    });
});
