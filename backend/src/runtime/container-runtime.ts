import * as http from 'http';
import * as https from 'https';

/**
 * Client for the runner service, the only component with the Docker socket. Releases (build a repository and run
 * it as `orbitron-live-<id>`, or apply it to the runner's Kubernetes cluster behind that name), probes, restarts,
 * rollbacks, scans and LocalStack jobs all go through it. Without RUNNER_URL the runtime is "none": every action
 * says so instead of pretending to work.
 */
export type ReleasePlatform = 'docker' | 'kubernetes';

export interface ContainerInfo {
    id: string;
    running: boolean;
    startedAt: string;
    status: string;
    memBytes: number;
    nanoCpus: number;
    image?: string;
    restartCount?: number;
    exitCode?: number;
    oomKilled?: boolean;
    /** a Kubernetes release: `running` means the forward runs and at least one pod is ready */
    platform?: ReleasePlatform;
    namespace?: string;
    pods?: Array<{ name: string; phase: string; ready: boolean; restarts: number }>;
}

/** What the runner was started with; the API cannot change it. */
export interface RunnerCapabilities {
    release: boolean;
    kubernetes: boolean;
    provision: boolean;
    /** plans and applies in real AWS accounts, with the short-lived credentials of each request */
    cloud?: boolean;
    /** kind:<cluster> or registry:<host>, when Kubernetes releases are on */
    images: string | null;
}

export interface CloudJob {
    action: 'plan' | 'apply' | 'discard';
    deployId: string;
    region?: string;
    backend?: { bucket: string; key: string; region: string };
    credentials?: { accessKeyId: string; secretAccessKey: string; sessionToken: string };
    files?: Array<{ name: string; content: string }>;
    /** of the approved plan; the runner applies no other */
    digest?: string;
    approved?: boolean;
}

export interface ReleaseRequest {
    name: string;
    host: 'github' | 'gitlab' | 'bitbucket';
    repo: string;
    ref: string;
    /** folder of the repository to build, for one service of a monorepo */
    directory?: string;
    tag: string;
    port: number;
    containerPort: number;
    token?: string;
    dockerfile?: string;
    dockerignore?: string;
    memoryMb?: number;
    cpus?: number;
    /** kubernetes: the runner applies `manifests` (the generated ones) to its cluster instead of running a container */
    platform?: ReleasePlatform;
    manifests?: unknown[];
    /** the app's variables: a build step can mount them as secrets, and the app is started with them */
    env?: Record<string, string>;
}
export interface ReleaseResult {
    ok: boolean;
    /** where it stopped: build; load (image into the cluster), apply or rollout (Kubernetes); run when it got through */
    stage: 'build' | 'load' | 'apply' | 'rollout' | 'run';
    image: string;
    dockerfile: 'repository' | 'generated';
    buildSeconds: number;
    log: string;
    timedOut?: boolean;
    platform: ReleasePlatform;
    namespace?: string;
    objects?: number;
    rolloutSeconds?: number;
    loadedInto?: string;
    /** Trivy on the built image; absent when the build failed or the runner predates image scanning */
    imageScan?: ScanOutcome & { ms?: number };
}
export interface RunRequest {
    name: string;
    image: string;
    port: number;
    containerPort: number;
    memoryMb?: number;
    cpus?: number;
    platform?: ReleasePlatform;
    env?: Record<string, string>;
}
export interface ProbeResult {
    reachable: boolean;
    status: number | null;
    ms: number;
    error?: string;
}

export interface ContainerRuntime {
    readonly kind: 'runner' | 'none';
    capabilities(): Promise<RunnerCapabilities>;
    release(o: ReleaseRequest): Promise<ReleaseResult>;
    run(o: RunRequest): Promise<void>;
    probe(port: number, path?: string): Promise<ProbeResult>;
    /** images=false stops (a Kubernetes release scales to 0), true also deletes its images (and namespace) */
    remove(name: string, images?: boolean, platform?: ReleasePlatform): Promise<void>;
    inspect(name: string): Promise<ContainerInfo | null>;
    logs(name: string, tail?: number): Promise<string[]>;
    restart(name: string): Promise<void>;
    update(name: string, limits: { memoryMb?: number; cpus?: number }): Promise<void>;
}

export const PORT_MIN = 4500;
export const PORT_MAX = 4899;
export const MAX_MEMORY_MB = 2048;
export const MAX_CPUS = 4;

const NAME_RE = /^orbitron-live-[a-z0-9]{1,64}$/;

export function assertName(name: string): void {
    if (!NAME_RE.test(String(name))) throw new Error('Invalid container name');
}
export function assertPort(port: number): void {
    if (!Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) throw new Error(`Port must be ${PORT_MIN}-${PORT_MAX}`);
}
export function assertLimits(l: { memoryMb?: number; cpus?: number }): void {
    if (l.memoryMb === undefined && l.cpus === undefined) throw new Error('Nothing to update');
    if (l.memoryMb !== undefined && !(Number.isInteger(l.memoryMb) && l.memoryMb >= 64 && l.memoryMb <= MAX_MEMORY_MB)) {
        throw new Error(`memoryMb must be 64-${MAX_MEMORY_MB}`);
    }
    if (l.cpus !== undefined && !(typeof l.cpus === 'number' && l.cpus >= 0.1 && l.cpus <= MAX_CPUS)) {
        throw new Error(`cpus must be 0.1-${MAX_CPUS}`);
    }
}

export type ScanTool = 'validate' | 'checkov' | 'hadolint';
export interface ScanOutcome {
    /** false = the job could not run at all (runner/scanner image unavailable) */
    available: boolean;
    code: number;
    stdout: string;
    stderr: string;
    timedOut?: boolean;
}
/** Normalises a scan outcome nested in a runner answer (the release's image scan); anything malformed is dropped. */
export function toScanOutcome(x: any): (ScanOutcome & { ms?: number }) | undefined {
    if (!x || typeof x !== 'object' || typeof x.available !== 'boolean') return undefined;
    return {
        available: x.available,
        code: typeof x.code === 'number' ? x.code : 1,
        stdout: String(x.stdout ?? ''),
        stderr: String(x.stderr ?? ''),
        timedOut: Boolean(x.timedOut),
        ms: typeof x.ms === 'number' ? x.ms : undefined,
    };
}
export const SCAN_TIMEOUT_MS = 200_000;
export const PROVISION_TIMEOUT_MS = 620_000;
/** build (15 min) + loading the image into a cluster (5 min) + apply and rollout (up to 17 min), with room to spare */
export const RELEASE_TIMEOUT_MS = 2_280_000;
export type ProvisionAction = 'plan' | 'apply' | 'destroy';

export const NO_RUNNER = 'No runner is configured (set RUNNER_URL and RUNNER_TOKEN), so nothing can be built or run.';

/** The runtime when no runner is configured: reads return nothing, actions fail with a clear message. */
export class NoRuntime implements ContainerRuntime {
    readonly kind = 'none' as const;
    private fail(): never {
        throw new Error(NO_RUNNER);
    }
    async capabilities(): Promise<RunnerCapabilities> {
        return { release: false, kubernetes: false, provision: false, images: null };
    }
    async release(): Promise<ReleaseResult> {
        this.fail();
    }
    async run(): Promise<void> {
        this.fail();
    }
    async probe(): Promise<ProbeResult> {
        return { reachable: false, status: null, ms: 0, error: 'no runner' };
    }
    async remove(): Promise<void> {
        /* nothing to remove */
    }
    async inspect(): Promise<ContainerInfo | null> {
        return null;
    }
    async logs(): Promise<string[]> {
        return [];
    }
    async restart(): Promise<void> {
        this.fail();
    }
    async update(): Promise<void> {
        this.fail();
    }
}

type FetchFn = (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<any>;
}>;

/**
 * Minimal JSON client on node:http(s). Global fetch gives up waiting for response headers after 300 s, which is
 * shorter than a provisioning job can legitimately take; this one only stops at the caller's abort signal.
 */
export const nodeHttpFetch: FetchFn = (url, init) =>
    new Promise((resolve, reject) => {
        const u = new URL(url);
        const mod = u.protocol === 'https:' ? https : http;
        const req = mod.request(u, { method: init.method, headers: init.headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                const status = res.statusCode ?? 0;
                resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text) });
            });
            res.on('error', reject);
        });
        req.on('error', reject);
        if (init.signal) {
            const onAbort = () => {
                req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            };
            if (init.signal.aborted) onAbort();
            else init.signal.addEventListener('abort', onAbort, { once: true });
        }
        if (init.body) req.write(init.body);
        req.end();
    });

export class RemoteRunnerRuntime implements ContainerRuntime {
    readonly kind = 'runner' as const;
    constructor(
        private readonly baseUrl: string,
        private readonly token: string,
        private readonly fetchFn: FetchFn = nodeHttpFetch,
        private readonly timeoutMs = 60_000,
    ) {
        if (!token) throw new Error('RUNNER_TOKEN is required when RUNNER_URL is set');
    }

    private async call(method: 'GET' | 'POST', route: string, body?: unknown, allow404 = false, timeoutMs = this.timeoutMs): Promise<any> {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, '')}${route}`, {
                method,
                headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: ctrl.signal,
            });
            if (res.status === 404 && allow404) return null;
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`runner ${route.split('?')[0]} failed (${res.status}): ${String(data?.error ?? 'unknown error').slice(0, 200)}`);
            return data;
        } catch (e: any) {
            if (e?.name === 'AbortError') throw new Error(`runner ${route.split('?')[0]} timed out`, { cause: e });
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    /** An older runner has no /v1/capabilities: it can release containers when it is reachable, nothing more. */
    async capabilities(): Promise<RunnerCapabilities> {
        try {
            const r = await this.call('GET', '/v1/capabilities', undefined, true, 10_000);
            if (!r) return { release: true, kubernetes: false, provision: false, images: null };
            return {
                release: r.release === true,
                kubernetes: r.kubernetes === true,
                provision: r.provision === true,
                cloud: r.cloud === true,
                images: typeof r.images === 'string' ? r.images : null,
            };
        } catch {
            return { release: false, kubernetes: false, provision: false, images: null };
        }
    }
    async release(o: ReleaseRequest): Promise<ReleaseResult> {
        assertName(o.name);
        assertPort(o.port);
        const r = await this.call('POST', '/v1/release', o, false, RELEASE_TIMEOUT_MS);
        const stages: ReleaseResult['stage'][] = ['build', 'load', 'apply', 'rollout', 'run'];
        return {
            ok: r.ok === true,
            stage: stages.includes(r.stage) ? r.stage : 'build',
            image: String(r.image ?? ''),
            dockerfile: r.dockerfile === 'repository' ? 'repository' : 'generated',
            buildSeconds: Number(r.buildSeconds ?? 0),
            log: String(r.log ?? ''),
            timedOut: Boolean(r.timedOut),
            platform: r.platform === 'kubernetes' ? 'kubernetes' : 'docker',
            namespace: typeof r.namespace === 'string' ? r.namespace : undefined,
            objects: typeof r.objects === 'number' ? r.objects : undefined,
            rolloutSeconds: typeof r.rolloutSeconds === 'number' ? r.rolloutSeconds : undefined,
            loadedInto: typeof r.loadedInto === 'string' ? r.loadedInto : undefined,
            imageScan: toScanOutcome(r.imageScan),
        };
    }
    async run(o: RunRequest) {
        assertName(o.name);
        assertPort(o.port);
        await this.call('POST', '/v1/run', o);
    }
    async probe(port: number, path = '/'): Promise<ProbeResult> {
        assertPort(port);
        try {
            const r = await this.call('GET', `/v1/probe?port=${port}&path=${encodeURIComponent(path)}`, undefined, false, 15_000);
            return { reachable: r.reachable === true, status: typeof r.status === 'number' ? r.status : null, ms: Number(r.ms ?? 0), error: r.error };
        } catch (e: any) {
            return { reachable: false, status: null, ms: 0, error: String(e?.message ?? e).slice(0, 160) };
        }
    }
    async remove(name: string, images = false, platform?: ReleasePlatform) {
        assertName(name);
        await this.call('POST', '/v1/remove', { name, images, ...(platform ? { platform } : {}) }).catch(() => undefined);
    }
    async inspect(name: string): Promise<ContainerInfo | null> {
        assertName(name);
        try {
            return await this.call('GET', `/v1/inspect?name=${encodeURIComponent(name)}`, undefined, true);
        } catch {
            return null;
        }
    }
    async logs(name: string, tail = 35): Promise<string[]> {
        assertName(name);
        try {
            const r = await this.call('GET', `/v1/logs?name=${encodeURIComponent(name)}&tail=${Math.floor(tail)}`, undefined, true);
            return Array.isArray(r?.logs) ? r.logs : [];
        } catch {
            return [];
        }
    }
    /** Runs one scanner tool in an ephemeral, network-restricted job on the runner. */
    async scan(tool: ScanTool, files: Array<{ name: string; content: string }>): Promise<ScanOutcome> {
        try {
            const r = await this.call('POST', '/v1/scan', { tool, files }, false, SCAN_TIMEOUT_MS);
            return {
                available: r.available !== false,
                code: Number(r.code ?? 1),
                stdout: String(r.stdout ?? ''),
                stderr: String(r.stderr ?? ''),
                timedOut: Boolean(r.timedOut),
            };
        } catch (e: any) {
            return { available: false, code: 1, stdout: '', stderr: String(e?.message ?? e), timedOut: false };
        }
    }
    /** tofu plan/apply/destroy against LocalStack in an ephemeral job; the runner decides endpoint, network and credentials. */
    /** Plans or applies in a real AWS account. An apply can take most of an hour (a Multi-AZ database). */
    async cloud(body: CloudJob): Promise<ScanOutcome> {
        try {
            const r = await this.call('POST', '/v1/cloud', body, false, body.action === 'apply' ? 65 * 60_000 : PROVISION_TIMEOUT_MS);
            return {
                available: r.available !== false,
                code: Number(r.code ?? 1),
                stdout: String(r.stdout ?? ''),
                stderr: String(r.stderr ?? ''),
                timedOut: Boolean(r.timedOut),
            };
        } catch (e: any) {
            return { available: false, code: 1, stdout: '', stderr: String(e?.message ?? e), timedOut: false };
        }
    }

    async provision(
        action: ProvisionAction,
        body: { deployId: string; files?: Array<{ name: string; content: string }>; region?: string; approved?: boolean },
    ): Promise<ScanOutcome> {
        try {
            const r = await this.call('POST', '/v1/provision', { action, ...body }, false, PROVISION_TIMEOUT_MS);
            return {
                available: r.available !== false,
                code: Number(r.code ?? 1),
                stdout: String(r.stdout ?? ''),
                stderr: String(r.stderr ?? ''),
                timedOut: Boolean(r.timedOut),
            };
        } catch (e: any) {
            return { available: false, code: 1, stdout: '', stderr: String(e?.message ?? e), timedOut: false };
        }
    }
    async restart(name: string) {
        assertName(name);
        await this.call('POST', '/v1/restart', { name });
    }
    async update(name: string, limits: { memoryMb?: number; cpus?: number }) {
        assertName(name);
        assertLimits(limits);
        await this.call('POST', '/v1/update', { name, ...limits });
    }
}

let current: ContainerRuntime | null = null;

export function createContainerRuntime(env: NodeJS.ProcessEnv = process.env): ContainerRuntime {
    if (env.RUNNER_URL) return new RemoteRunnerRuntime(env.RUNNER_URL, env.RUNNER_TOKEN ?? '');
    return new NoRuntime();
}

export function getContainerRuntime(): ContainerRuntime {
    return (current ??= createContainerRuntime());
}

/** Test seam. */
export function setContainerRuntime(rt: ContainerRuntime | null): void {
    current = rt;
}
