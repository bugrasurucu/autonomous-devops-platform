import type { Deployment } from '../generated/prisma/client';
import type { ContainerRuntime, ReleaseRequest, ReleaseResult, RunnerCapabilities, RunRequest } from '../runtime/container-runtime';
import { setContainerRuntime } from '../runtime/container-runtime';
import { generateBundle } from './bundle';
import { bundleManifests, ReleaseService } from './release.service';
import type { RepoAnalysis } from './repo-analyzer';
import type { ReleaseState } from './types';

const analysis: RepoAnalysis = {
    host: 'github',
    repo: 'acme/shop-api',
    ref: 'main',
    commit: '0123456789abcdef',
    description: '',
    rootFiles: ['package.json', 'package-lock.json', 'server.js'],
    runtime: 'node',
    framework: null,
    runtimeVersion: null,
    packageManager: 'npm',
    port: 3000,
    portSource: 'framework-default',
    hasDockerfile: false,
    dockerfile: null,
    hasDockerignore: false,
    hasBuildScript: false,
    startCommand: 'npm start',
    entrypoint: 'server.js',
    databases: [],
    dependencies: [],
    envKeys: [],
    monorepo: false,
    private: false,
};

function deployment(provider: 'aws' | 'kubernetes', release: ReleaseState | null = null): Deployment {
    const bundle = generateBundle(analysis, {
        projectName: 'Shop API',
        provider,
        region: provider === 'aws' ? 'us-east-1' : 'default',
        environment: 'staging',
    });
    return {
        id: 'd-1',
        userId: 'u-1',
        deployId: 'dep42',
        projectName: 'Shop API',
        provider,
        environment: 'staging',
        commit: analysis.commit,
        analysis,
        bundle,
        release,
        status: 'deploying',
    } as unknown as Deployment;
}

/** A runner that answers from the test's script and records what it was asked. */
function fakeRuntime(caps: Partial<RunnerCapabilities>, result: Partial<ReleaseResult>, probeOk = true) {
    const released: ReleaseRequest[] = [];
    const ran: RunRequest[] = [];
    const rt: ContainerRuntime = {
        kind: 'runner',
        capabilities: async () => ({ release: true, kubernetes: false, provision: false, images: null, ...caps }),
        release: async (o) => {
            released.push(o);
            return {
                ok: true,
                stage: 'run',
                image: `orbitron-app-dep42:${o.tag}`,
                dockerfile: 'generated',
                buildSeconds: 4,
                log: 'build log',
                platform: 'docker',
                ...result,
            };
        },
        run: async (o) => {
            ran.push(o);
        },
        probe: async () => (probeOk ? { reachable: true, status: 200, ms: 9 } : { reachable: false, status: null, ms: 0, error: 'ECONNREFUSED' }),
        remove: async () => undefined,
        inspect: async () => null,
        logs: async () => ['container log'],
        restart: async () => undefined,
        update: async () => undefined,
    };
    return { rt, released, ran };
}

function service() {
    const saved: ReleaseState[] = [];
    const prisma = {
        deployment: {
            findMany: async () => [],
            update: async ({ data }: { data: { release: ReleaseState } }) => {
                saved.push(JSON.parse(JSON.stringify(data.release)));
            },
        },
    };
    const s = new ReleaseService(prisma as never);
    s.startupMs = 30;
    s.probeEveryMs = 5;
    return { s, saved };
}

afterEach(() => setContainerRuntime(null));

describe('bundleManifests', () => {
    it('reads every object of the generated Kubernetes manifests', () => {
        const kinds = bundleManifests(deployment('kubernetes').bundle as never).map((o) => (o as { kind: string }).kind);
        expect(kinds).toEqual(['Namespace', 'ServiceAccount', 'Deployment', 'Service', 'PodDisruptionBudget', 'HorizontalPodAutoscaler', 'NetworkPolicy']);
    });

    it('has nothing for a cloud target', () => {
        expect(bundleManifests(deployment('aws').bundle as never)).toEqual([]);
    });
});

describe('ReleaseService.release', () => {
    it('applies a Kubernetes target to the runner cluster from its generated manifests and probes it through the forward', async () => {
        const { rt, released } = fakeRuntime(
            { kubernetes: true, images: 'kind:orbitron' },
            { platform: 'kubernetes', namespace: 'orbitron-dep42', objects: 6, rolloutSeconds: 7, loadedInto: '1 node of kind cluster orbitron' },
        );
        setContainerRuntime(rt);
        const { s } = service();
        const out = await s.release(deployment('kubernetes'), null);

        expect(released[0].platform).toBe('kubernetes');
        expect((released[0].manifests ?? []).map((o) => (o as { kind: string }).kind)).toContain('Deployment');
        expect(out.status).toBe('passed');
        expect(out.checks.map((c) => [c.tool, c.ok])).toEqual([
            ['docker build', true],
            ['trivy image', null],
            ['kubectl apply', true],
            ['kubectl rollout', true],
            ['HTTP probe', true],
        ]);
        expect(out.checks[2].summary).toBe('applied 6 objects to namespace orbitron-dep42, the image loaded into 1 node of kind cluster orbitron');
        expect(out.checks[4].summary).toMatch(/through the port-forward$/);
        expect(out.summary).toMatch(/^running in namespace orbitron-dep42 at http:\/\/localhost:\d+$/);
        expect(out.release).toMatchObject({ platform: 'kubernetes', namespace: 'orbitron-dep42', status: 'healthy' });
    });

    it('runs a Kubernetes target as a container when the runner has no cluster, and says the manifests were not applied', async () => {
        const { rt, released } = fakeRuntime({ kubernetes: false }, {});
        setContainerRuntime(rt);
        const { s } = service();
        const out = await s.release(deployment('kubernetes'), null);

        expect(released[0].platform).toBeUndefined();
        expect(released[0].manifests).toBeUndefined();
        expect(out.status).toBe('passed');
        const note = out.checks.find((c) => c.id === 'cluster');
        expect(note).toMatchObject({ executed: false, ok: null, blocking: false });
        expect(note?.summary).toMatch(/RUNNER_KUBERNETES is off/);
        expect(out.release?.platform).toBe('docker');
    });

    it('reports the Trivy scan of the built image as a non-blocking check, REAL only when the runner scanned it', async () => {
        const stdout = JSON.stringify({ counts: { CRITICAL: 0, HIGH: 1 }, total: 1, top: [], dbUpdatedAt: '2026-12-20T00:00:00Z' });
        const { rt } = fakeRuntime({}, { imageScan: { available: true, code: 0, stdout, stderr: '', ms: 3100 } });
        setContainerRuntime(rt);
        const out = await service().s.release(deployment('aws'), null);
        expect(out.status).toBe('passed');
        expect(out.checks.find((c) => c.id === 'trivy')).toMatchObject({
            tool: 'trivy image',
            executed: true,
            ok: false,
            blocking: false,
            durationMs: 3100,
            summary: '1 HIGH (vulnerability DB of 2026-12-20)',
        });

        const { rt: old } = fakeRuntime({}, {});
        setContainerRuntime(old);
        const notRun = (await service().s.release(deployment('aws'), null)).checks.find((c) => c.id === 'trivy');
        expect(notRun).toMatchObject({ executed: false, ok: null, blocking: false });
        expect(notRun?.durationMs).toBeUndefined();
    });

    it('a cloud target is released as a container, as before', async () => {
        const { rt, released } = fakeRuntime({ kubernetes: true }, {});
        setContainerRuntime(rt);
        const { s } = service();
        const out = await s.release(deployment('aws'), null);
        expect(released[0].platform).toBeUndefined();
        expect(out.checks.map((c) => c.tool)).toEqual(['docker build', 'trivy image', 'HTTP probe']);
        expect(out.summary).toMatch(/^running at http:\/\/localhost:\d+$/);
    });

    it('a rollout whose pods never get ready is not probed; the last healthy image is rolled out again', async () => {
        const previous: ReleaseState = {
            container: 'orbitron-live-dep42',
            port: 4512,
            containerPort: 3000,
            image: 'orbitron-app-dep42:old',
            status: 'healthy',
            url: 'http://localhost:4512',
            platform: 'kubernetes',
            namespace: 'orbitron-dep42',
            history: [{ image: 'orbitron-app-dep42:old', commit: 'old', at: '2026-12-01T00:00:00Z', result: 'healthy' }],
        };
        const { rt, ran } = fakeRuntime(
            { kubernetes: true },
            {
                ok: false,
                stage: 'rollout',
                platform: 'kubernetes',
                namespace: 'orbitron-dep42',
                objects: 6,
                rolloutSeconds: 180,
                log: '--- logs of api-7d9\nError: Cannot find module',
            },
        );
        setContainerRuntime(rt);
        const { s } = service();
        const out = await s.release(deployment('kubernetes', previous), null);

        expect(out.status).toBe('failed');
        expect(out.checks.map((c) => [c.tool, c.ok])).toEqual([
            ['docker build', true],
            ['trivy image', null],
            ['kubectl apply', true],
            ['kubectl rollout', false],
            ['rollback', true],
        ]);
        expect(ran).toEqual([{ name: 'orbitron-live-dep42', image: 'orbitron-app-dep42:old', port: 4512, containerPort: 3000, platform: 'kubernetes' }]);
        expect(out.evidence).toMatch(/Cannot find module/);
        expect(out.release).toMatchObject({ status: 'healthy', image: 'orbitron-app-dep42:old' });
    });

    it('an apply the cluster refuses leaves the previous release running and records the image as not applied', async () => {
        const previous: ReleaseState = {
            container: 'orbitron-live-dep42',
            port: 4512,
            containerPort: 3000,
            image: 'orbitron-app-dep42:old',
            status: 'healthy',
            url: 'http://localhost:4512',
            platform: 'kubernetes',
            history: [{ image: 'orbitron-app-dep42:old', commit: 'old', at: '2026-12-01T00:00:00Z', result: 'healthy' }],
        };
        const { rt, ran } = fakeRuntime(
            { kubernetes: true },
            {
                ok: false,
                stage: 'apply',
                platform: 'kubernetes',
                namespace: 'orbitron-dep42',
                log: 'Error from server (Forbidden): pods "api" is forbidden: violates PodSecurity "restricted:latest"',
            },
        );
        setContainerRuntime(rt);
        const { s } = service();
        const out = await s.release(deployment('kubernetes', previous), null);

        expect(out.status).toBe('failed');
        expect(out.checks[2]).toMatchObject({ tool: 'kubectl apply', executed: true, ok: false });
        expect(out.summary).toMatch(/^kubectl apply failed: Error from server \(Forbidden\).*; the previous release keeps running$/);
        expect(ran).toEqual([]);
        expect(out.release).toMatchObject({ status: 'healthy', image: 'orbitron-app-dep42:old', url: 'http://localhost:4512' });
        expect(out.release?.history[out.release.history.length - 1]).toMatchObject({ result: 'not-applied' });
    });
});
